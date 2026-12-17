import { DEFAULT_SERVER_PORT } from '@yt-hub/shared';
import QRCode from 'qrcode';
import { createHubServer } from './server.js';

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? DEFAULT_SERVER_PORT);
  const httpsPort = process.env.HTTPS_PORT === '0' ? null : Number(process.env.HTTPS_PORT ?? port + 1);
  const host = process.env.HOST ?? '0.0.0.0';
  const instance = await createHubServer({ port, httpsPort, host });
  const info = await instance.getPairingInfo();
  const qrTerminal = await QRCode.toString(info.primaryUrl, { type: 'terminal', small: true });

  console.log('\n=== YT Hub Bridge Server ===');
  console.log(`HTTP  (Extension & CA): http://${host}:${instance.port}`);
  if (instance.httpsPort) {
    console.log(`HTTPS (iPhone Remote):  https://${host}:${instance.httpsPort}`);
  }
  console.log(`Pairing PIN: ${info.pin}`);
  console.log('\nAvailable URLs (open on iPhone):');
  for (const item of info.urls) {
    console.log(`  - ${item.label}: ${item.baseUrl}`);
    if (item.httpsBaseUrl && item.kind !== 'local') {
      console.log(`    Certificado CA (1a vez): ${item.httpBaseUrl}/ca.crt`);
    }
  }
  console.log('\nScan QR with iPhone Camera (includes token):');
  console.log(qrTerminal);

  const shutdown = async () => {
    console.log('\nShutting down YT Hub...');
    await instance.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start YT Hub server:', err);
  process.exit(1);
});
