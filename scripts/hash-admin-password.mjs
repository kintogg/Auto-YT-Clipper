#!/usr/bin/env node

import { pbkdf2Sync, randomBytes } from "node:crypto";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const password = Buffer.concat(chunks).toString("utf8").replace(/[\r\n]+$/, "");
if (password.length < 12) {
  process.stderr.write("Admin password must contain at least 12 characters.\n");
  process.exit(1);
}
const iterations = 310_000;
const salt = randomBytes(24);
const hash = pbkdf2Sync(password, salt, iterations, 32, "sha256");
process.stdout.write(
  `pbkdf2_sha256:${iterations}:${salt.toString("base64url")}:${hash.toString("base64url")}\n`,
);
