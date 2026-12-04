'use strict';

const test = require('node:test');

test('blocked', () => { setInterval(() => {}, 1000); });
