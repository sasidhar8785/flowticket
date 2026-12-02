/**
 * Integration Engine Service entry point. See app.js for the implementation.
 */

import { createApp } from './app.js';
import { providers } from './lib/providers.js';
import { isEncryptionConfigured } from './lib/credentials.js';

const port = process.env.PORT || 3018;

createApp().listen(port, () => {
  console.log(`Integration Engine listening on port ${port} (providers: ${Object.keys(providers).join(', ')})`);
  if (!isEncryptionConfigured()) {
    console.warn('Integration Engine: INTEGRATION_ENCRYPTION_KEY is not set; integrations are disabled until it is configured');
  }
});
