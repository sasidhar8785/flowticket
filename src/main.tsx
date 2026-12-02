
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'

// Dates follow the user's time zone / language / date format (Profile > Preferences).
import { installDateLocalization } from './lib/datetime'
installDateLocalization()

// Initialize Elastic APM RUM for Service Map integration
import { initElasticAPM } from './lib/elastic-apm-rum'
initElasticAPM()

console.log("Main: Initializing React app");

createRoot(document.getElementById("root")!).render(
  <App />
);
