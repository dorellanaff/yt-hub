import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import { getReachableAddresses } from './network.js';

export interface TlsBundle {
  caCertPem: string;
  certPem: string;
  keyPem: string;
  sanIps: string[];
}

function randomSerialHex(): string {
  return forge.util.bytesToHex(forge.random.getBytesSync(16));
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86_400_000);
}

function createCa(certsDir: string): {
  caCert: forge.pki.Certificate;
  caKey: forge.pki.rsa.PrivateKey;
  caCertPem: string;
} {
  const caCertPath = path.join(certsDir, 'ca.crt');
  const caKeyPath = path.join(certsDir, 'ca.key');

  if (fs.existsSync(caCertPath) && fs.existsSync(caKeyPath)) {
    try {
      const caCertPem = fs.readFileSync(caCertPath, 'utf8');
      const caKeyPem = fs.readFileSync(caKeyPath, 'utf8');
      return {
        caCert: forge.pki.certificateFromPem(caCertPem),
        caKey: forge.pki.privateKeyFromPem(caKeyPem) as forge.pki.rsa.PrivateKey,
        caCertPem
      };
    } catch {
      // Regenerate if corrupted
    }
  }

  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerialHex();
  const now = new Date();
  cert.validity.notBefore = addDays(now, -1);
  cert.validity.notAfter = addDays(now, 3650);

  const attrs = [
    { name: 'commonName', value: 'YT Hub Local CA' },
    { name: 'organizationName', value: 'YT Hub' }
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true },
    { name: 'subjectKeyIdentifier' }
  ]);

  cert.sign(keys.privateKey, forge.md.sha256.create());

  const caCertPem = forge.pki.certificateToPem(cert);
  const caKeyPem = forge.pki.privateKeyToPem(keys.privateKey);
  fs.mkdirSync(certsDir, { recursive: true });
  fs.writeFileSync(caCertPath, caCertPem);
  fs.writeFileSync(caKeyPath, caKeyPem, { mode: 0o600 });

  return { caCert: cert, caKey: keys.privateKey, caCertPem };
}

export function ensureTlsCertificates(dataDir?: string, extraIps: string[] = []): TlsBundle {
  const baseDir = dataDir ?? path.join(os.homedir(), '.yt-hub');
  const certsDir = path.join(baseDir, 'certs');
  const { caCert, caKey, caCertPem } = createCa(certsDir);

  const detectedIps = getReachableAddresses().map((a) => a.ip);
  const sanIps = Array.from(new Set(['127.0.0.1', ...detectedIps, ...extraIps])).sort();

  const certPath = path.join(certsDir, 'server.crt');
  const keyPath = path.join(certsDir, 'server.key');
  const metaPath = path.join(certsDir, 'san-ips.json');

  if (fs.existsSync(certPath) && fs.existsSync(keyPath) && fs.existsSync(metaPath)) {
    try {
      const savedIps = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as string[];
      const certPem = fs.readFileSync(certPath, 'utf8');
      const keyPem = fs.readFileSync(keyPath, 'utf8');
      const existing = forge.pki.certificateFromPem(certPem);
      const stillValid = existing.validity.notAfter.getTime() > Date.now() + 7 * 86_400_000;
      if (stillValid && JSON.stringify(savedIps) === JSON.stringify(sanIps)) {
        return { caCertPem, certPem, keyPem, sanIps };
      }
    } catch {
      // Regenerate below
    }
  }

  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerialHex();
  const now = new Date();
  cert.validity.notBefore = addDays(now, -1);
  // Apple iOS requires leaf cert lifetime <= 398 days
  cert.validity.notAfter = addDays(now, 365);

  cert.setSubject([
    { name: 'commonName', value: sanIps.find((ip) => ip !== '127.0.0.1') ?? 'localhost' },
    { name: 'organizationName', value: 'YT Hub' }
  ]);
  cert.setIssuer(caCert.subject.attributes);

  const altNames: Array<{ type: number; value?: string; ip?: string }> = [
    { type: 2, value: 'localhost' },
    ...sanIps.map((ip) => ({ type: 7, ip }))
  ];

  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
    { name: 'subjectKeyIdentifier' }
  ]);

  cert.sign(caKey, forge.md.sha256.create());

  const certPem = forge.pki.certificateToPem(cert);
  const keyPem = forge.pki.privateKeyToPem(keys.privateKey);
  fs.writeFileSync(certPath, certPem);
  fs.writeFileSync(keyPath, keyPem, { mode: 0o600 });
  fs.writeFileSync(metaPath, JSON.stringify(sanIps));

  return { caCertPem, certPem, keyPem, sanIps };
}
