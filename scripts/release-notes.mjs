// Turns the commit messages since the last release into plain-English notes for the Updates page.
//   feat: …  → "Added"    fix: …  → "Fixed"      perf:/anything else → "Improved"
//   "feat: Updates page — see what's new" → "**Updates page** — see what's new" (text before " — " is bold)
//   chore/ci/build/docs/test/style/refactor commits and version bumps are left out (users don't care).
// release-notes.md, when edited for this release, replaces all of this (see below).
// Usage: node scripts/release-notes.mjs [tag]   (tag = the release being made; default HEAD)
import { execFileSync } from 'child_process';

const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const to = process.argv[2] || 'HEAD';
const from = git('describe', '--tags', '--abbrev=0', `${to}^`);

// Hand-written notes win: if release-notes.md changed since the last release, it is this release's changelog
// (plain-English "**Feature** — what it does for you" bullets, like 1.0.0). Unchanged → fall back to commit titles.
const NOTES = 'release-notes.md';
if (from && git('diff', '--name-only', from, to, '--', NOTES)) {
  const text = git('show', `${to}:${NOTES}`).replace(/<!--[\s\S]*?-->/g, '').trim();
  if (text) { console.log(text); process.exit(0); }
}
const subjects = git('log', '--no-merges', '--pretty=%s', from ? `${from}..${to}` : to).split('\n').filter(Boolean);

const groups = { Added: [], Fixed: [], Improved: [] };
for (const s of subjects) {
  const m = s.match(/^(\w+)(\([^)]*\))?!?:\s*(.+)$/);
  const type = m ? m[1].toLowerCase() : '';
  if (/^v?\d+\.\d+\.\d+$/.test(s) || ['chore', 'ci', 'build', 'docs', 'test', 'style', 'refactor'].includes(type)) continue;
  let text = (m ? m[3] : s).trim().replace(/\.$/, '');
  text = text[0].toUpperCase() + text.slice(1);
  if (text.includes(' — ')) text = text.replace(/^(.+?) — /, '**$1** — ');
  const g = type === 'feat' ? groups.Added : type === 'fix' ? groups.Fixed : groups.Improved;
  if (!g.includes(text)) g.push(text);
}
const n = (k, one, many) => groups[k].length ? `${groups[k].length === 1 ? one : groups[k].length + ' ' + many}` : '';
const parts = [n('Added', 'a new feature', 'new features'), n('Improved', 'an improvement', 'improvements'), n('Fixed', 'a fix', 'fixes')].filter(Boolean);
const intro = parts.length ? `This update brings ${parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0]}.` : '';
const body = Object.entries(groups).filter(([, l]) => l.length).map(([h, l]) => `### ${h}\n${l.map(t => `- ${t}`).join('\n')}`).join('\n\n');
console.log(body ? `${intro}\n\n${body}` : 'Small fixes and improvements.');
