import cron from 'node-cron';

const excluded = cron.schedule('0 0 0 1 1 *', () => {}, { name: 'excluded-job' });
const unnamed = cron.schedule('0 0 0 1 1 *', () => {});

let runs = 0;
const task = cron.schedule(
  '0 0 0 1 1 *',
  () => {
    runs++;
    if (runs > 1) {
      throw new Error('Error in cron job');
    }
  },
  { name: 'my-cron-job', timezone: 'America/New_York' },
);

// Run a task by hand. Its schedule can't fire during the test. node-cron 3 only has `now()`.
async function runTask(cronTask) {
  try {
    await (cronTask.execute ? cronTask.execute() : cronTask.now());
  } catch {
    // The second run of the monitored task throws.
  }
}

async function run() {
  await runTask(excluded);
  await runTask(unnamed);
  await runTask(task);
  await runTask(task);
}

run();

setTimeout(() => process.exit(), 10_000);
