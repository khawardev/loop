// One command to ship an update to every installed Loop (Mac + Windows):
//   npm run release -- "feat: add update page"          commit everything with that message, bump patch, publish
//   npm run release -- minor "feat: big new thing"       same, bump minor (patch | minor | major)
//   npm run release                                      nothing to commit: just bump patch and publish
// It bumps the version, tags it, and pushes. (A plain `git push` to main also releases: CI tags the next patch, no commit to pull.) GitHub Actions then builds the DMG + EXE, writes the release
// notes from your commit messages, and installed apps show the update (with a dot) within 4 hours or on next launch.
import { execFileSync } from 'child_process';

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
const out = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();

const args = process.argv.slice(2);
const bump = ['patch', 'minor', 'major'].includes(args[0]) ? args.shift() : 'patch';
const message = args.join(' ').trim();

if (out('git', 'rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('Releases go out from main. Switch to main first.');
if (out('git', 'status', '--porcelain')) {
  if (!message) throw new Error('You have uncommitted changes. Pass a message: npm run release -- "feat: what changed"');
  run('git', 'add', '-A');
  run('git', 'commit', '-m', message);
}
run('git', 'pull', '--rebase', '--autostash');

console.log('\nUsers will see these notes:\n');
run('node', 'scripts/release-notes.mjs');

// CI-tagged releases don't bump package.json, so start from the newest tag
const last = out('git', 'tag', '-l', 'v*', '--sort=-v:refname').split('\n')[0];
if (last) run('npm', 'version', last.slice(1), '--no-git-tag-version', '--allow-same-version');
run('npm', 'version', bump, '--force', '-m', 'chore: release %s');
run('git', 'push', '--follow-tags');
const v = JSON.parse(out('git', 'show', 'HEAD:package.json')).version;
console.log(`\nv${v} pushed. Build + release (~5 min): https://github.com/khawardev/loop/actions`);
