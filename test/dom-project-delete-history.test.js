'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupSidebarDom, makeSampleProject } = require('./dom-setup');
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  ctx.evalPublic('setting-defaults.js');
  const w = ctx.window, p = makeSampleProject({ folder: 'repo' });
  w.api.platform = 'win32';
  w.cachedAllProjects = w.cachedProjects = [p];
  const calls = { preview: [] };
  return { ...ctx, w, p, calls,
    start: () => w.confirmAndDeleteProjectFolder(p),
    confirm: () => ctx.document.querySelector('.choice-dialog-confirm'),
    cancel: () => ctx.document.querySelector('.choice-dialog-cancel')?.click(),
  };
}

for (const layout of ['.worktrees', '.claude-worktrees', '.claude/worktrees', '.work-files/worktrees', 'external', 'independent-child', 'none', 'grouped-without-git-row']) {
  for (const discard of [false, true]) test(`project deletion explains worktree history: ${layout}, discard=${discard}`, async t => {
    const { createProjectDeletePlanner } = require('../src/main/projects/project-delete-plan');
    const { groupedOwner } = require('../src/main/projects/project-delete-owner');
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'delete-wording-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const h = setup(t);
    h.p.projectPath = repo;
    const project = groupedOwner({ alias: null, projectPath: repo });
    const grouped = !['external', 'independent-child', 'none'].includes(layout);
    const childPath = path.join(grouped ? repo : dir, grouped
      ? (layout === 'grouped-without-git-row' ? '.worktrees' : layout) : 'separate', 'child');
    const child = groupedOwner({ alias: null, projectPath: childPath });
    const group = (owner, id) => ({ ...owner, folderKey: id, runtime: 'claude', verified: true });
    const member = (owner, id) => ({ ...owner, id, conversationId: id, partId: id, folderKey: id,
      runtime: 'claude', cwd: owner.projectPath, verified: true, indexed: true, present: true,
      liveness: { state: 'stopped', source: 'descriptor' } });
    const groups = [group(project, h.p.folder)];
    const members = [member(project, h.p.folder)];
    if (layout !== 'none') {
      groups.push({ ...group(child, 'child'), ...(layout === 'independent-child' ? { parentProjectPath: repo } : {}) });
      members.push(member(child, 'child'));
    }
    const worktrees = ['none', 'grouped-without-git-row'].includes(layout) ? []
      : [{ path: childPath, branch: 'topic', removable: true, fingerprint: 'disk', sessions: [], dirty: [] }];
    const planner = createProjectDeletePlanner({
      waitForIndex: async () => {},
      readSnapshot: async () => ({ complete: true, initialScanComplete: true, revision: '1', declaredHosts: [],
        projects: [{ ...project, folderKeys: [h.p.folder] }] }),
      discoverOwnership: async () => ({ complete: true, groups, members, candidates: [] }),
      discoverSchedules: async () => ({ complete: true, schedules: [], candidates: [] }),
      readRuntimeState: async () => ({ complete: true, tabs: [], jobs: [], candidates: [] }),
      readRevision: async () => '1',
      worktrees: { preview: async () => worktrees },
    });
    let lastPlan;
    h.w.api.previewProjectDelete = async request => {
      h.calls.preview.push(request);
      const reply = await planner.preview(JSON.parse(JSON.stringify(request)));
      lastPlan = reply.plan;
      return { ...reply, token: 'wording-preview' };
    };
    h.w.localStorage.setItem('deleteProject.sessions', discard ? '1' : '0');
    const pending = h.start();
    try {
      for (let i = 0; i < 100 && (!h.confirm() || h.confirm().disabled); i++) await flush();
      assert.ok(h.confirm() && !h.confirm().disabled, 'the real planner must produce a confirmable dialog: ' + h.document.body.textContent);
      assert.equal(lastPlan.categories.sessions.effect, discard ? 'discard' : 'archive');
      assert.equal(lastPlan.members.some(row => row.id === 'child'), grouped);
      if (layout === 'independent-child') assert.equal(lastPlan.groups.find(row => row.folderKey === 'child').effect, 'kept');
      for (const selected of worktrees.length ? [false, true] : [false]) {
        if (selected) {
          h.document.querySelector('[data-choice-id="worktree:0"]').click();
          for (let i = 0; i < 100 && h.confirm().disabled; i++) await flush();
          assert.equal(h.confirm().disabled, false);
          assert.equal(lastPlan.worktrees[0].selected, true);
          assert.equal(lastPlan.members.some(row => row.id === 'child'), grouped, 'disk selection does not select metadata');
        }
        const dialog = h.document.querySelector('.choice-dialog').cloneNode(true);
        dialog.querySelectorAll('details').forEach(node => node.remove());
        assert.match(dialog.textContent, /Worktree session metadata grouped under this project is discarded or archived with it\./,
          'visible wording must explain that grouped worktree metadata follows the project choice');
        assert.match(dialog.textContent, /Independently owned worktree history is kept in Switchboard\./);
        assert.doesNotMatch(dialog.textContent, /Linked worktree history is kept in Switchboard\./);
        assert.match(dialog.textContent, /Other transcripts, schedules, memory and \.work-files stay on disk\./);
      }
    } finally { h.cancel(); await pending; }
  });
}
