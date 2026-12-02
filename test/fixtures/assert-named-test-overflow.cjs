'use strict';

const test = require('node:test');
const fs = require('node:fs');

test('overflow', () => {
  fs.writeFileSync(process.env.ASSERT_NAMED_TEST_CHILD_PID_FILE, String(process.pid));
  const chunk = Buffer.alloc(65536, 120);
  setInterval(() => fs.writeSync(1, chunk), 10);
});
