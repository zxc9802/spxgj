import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'jobs.json');

let jobs = {};
try {
  jobs = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch {
  jobs = {};
}

let timer = null;
let dirty = false;
function writeNow() {
  dirty = false;
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(jobs, null, 1));
  fs.renameSync(FILE + '.tmp', FILE);
}
function persist() {
  dirty = true;
  clearTimeout(timer);
  timer = setTimeout(writeNow, 120);
}

export function newId(prefix = '') {
  const t = Date.now().toString(36);
  return `${prefix}${t}${crypto.randomBytes(3).toString('hex')}`;
}

export const store = {
  get(id) {
    return jobs[id] || null;
  },
  list(kind) {
    return Object.values(jobs)
      .filter((j) => !kind || j.kind === kind)
      .sort((a, b) => b.createdAt - a.createdAt);
  },
  create(job) {
    const now = Date.now();
    jobs[job.id] = { ...job, createdAt: now, updatedAt: now };
    persist();
    return jobs[job.id];
  },
  update(id, patch) {
    const j = jobs[id];
    if (!j) return null;
    const p = typeof patch === 'function' ? patch(j) : patch;
    if (p) Object.assign(j, p);
    j.updatedAt = Date.now();
    persist();
    return j;
  },
  remove(id) {
    delete jobs[id];
    persist();
  },
  flush() {
    clearTimeout(timer);
    // 没有改动就不写，避免把别的进程刚写入的内容覆盖回旧版本
    if (dirty) writeNow();
  },
};
