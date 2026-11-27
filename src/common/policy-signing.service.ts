import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

@Injectable()
export class PolicySigningService {
  private readonly privateKeyPemOrDer: crypto.KeyObject | null;
  private readonly publicKeyObject: crypto.KeyObject | null;

  constructor(private readonly config: ConfigService) {
    const privB64 = this.config.get<string>('POLICY_SIGNING_PRIVATE_KEY')?.trim();
    const pubB64 = this.config.get<string>('POLICY_SIGNING_PUBLIC_KEY')?.trim();

    this.privateKeyPemOrDer = privB64
      ? crypto.createPrivateKey({
          key: Buffer.from(privB64, 'base64'),
          format: 'der',
          type: 'pkcs8',
        })
      : null;

    this.publicKeyObject = pubB64
      ? crypto.createPublicKey({
          key: Buffer.from(pubB64, 'base64'),
          format: 'der',
          type: 'spki',
        })
      : null;
  }

  hasSigningKey(): boolean {
    return this.privateKeyPemOrDer !== null;
  }

  getPublicKeySpkiBase64(): string | null {
    return this.config.get<string>('POLICY_SIGNING_PUBLIC_KEY')?.trim() ?? null;
  }

  signCanonicalPayload(payload: string): string {
    if (!this.privateKeyPemOrDer) {
      throw new Error('POLICY_SIGNING_PRIVATE_KEY is not configured');
    }
    return crypto
      .sign('sha256', Buffer.from(payload, 'utf8'), this.privateKeyPemOrDer)
      .toString('base64');
  }

  verifyCanonicalPayload(payload: string, signatureB64: string): boolean {
    if (!this.publicKeyObject) return false;
    try {
      return crypto.verify(
        'sha256',
        Buffer.from(payload, 'utf8'),
        this.publicKeyObject,
        Buffer.from(signatureB64, 'base64'),
      );
    } catch {
      return false;
    }
  }
}
