import app from './app.js';
import { env } from './config/env.js';
import { initializeCronJobs } from './utils/cron/init.js';

app.listen(env.port, () => {
  console.log(`EverPeople Express API running on http://localhost:${env.port}`);
  initializeCronJobs();
});
