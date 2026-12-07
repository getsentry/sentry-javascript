const fs = require('node:fs/promises');

const originalReadlink = fs.readlink;
const paths = new Map();
let calls = 0;
fs.readlink = function (...args) {
  calls++;
  const path = String(args[0]);
  paths.set(path, (paths.get(path) || 0) + 1);
  return originalReadlink.apply(this, args);
};

process.on('exit', () => {
  console.log(
    `NEXT_BUILD_IO ${JSON.stringify({
      pid: process.pid,
      calls,
      uniquePaths: paths.size,
      mostRepeated: [...paths].sort((a, b) => b[1] - a[1]).slice(0, 10),
    })}`,
  );
});
