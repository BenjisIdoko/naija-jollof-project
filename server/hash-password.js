#!/usr/bin/env node
const bcrypt = require('bcryptjs');
const pw = process.argv[2];
if (!pw) {
  console.error('Usage: node server/hash-password.js "your-strong-password"');
  process.exit(1);
}
console.log(bcrypt.hashSync(pw, 12));
