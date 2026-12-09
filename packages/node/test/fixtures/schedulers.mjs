// Jobs of four schedulers, each running every second under the preload, for a few seconds.
import { DatabaseSync } from 'node:sqlite';
import { CronJob } from 'cron';
import { Cron } from 'croner';
import nodeCron from 'node-cron';
import schedule from 'node-schedule';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE runs (job TEXT)');
const run = (job) => db.prepare('INSERT INTO runs (job) VALUES (?)').run(job);

const jobs = [
  CronJob.from({
    cronTime: '* * * * * *',
    name: 'cleanup',
    start: true,
    onTick: async () => {
      run('cleanup');
      await new Promise((resolve) => setTimeout(resolve, 20));
      console.log('cleanup done');
    },
  }),
  new Cron('* * * * * *', { name: 'digest' }, () => {
    run('digest');
  }),
  nodeCron.schedule('* * * * * *', () => run('ping'), { name: 'ping' }),
  schedule.scheduleJob('report', '* * * * * *', () => {
    run('report');
    throw new Error('the report failed');
  }),
];
// node-schedule emits a task's error: without a listener, the process would stop.
jobs[3].on('error', () => {});
await new Promise((resolve) => setTimeout(resolve, 2600));
jobs[0].stop();
jobs[1].stop();
jobs[2].stop();
schedule.gracefulShutdown();
// The last profiles are written after their task.
await new Promise((resolve) => setTimeout(resolve, 300));
console.log(JSON.stringify({}));
