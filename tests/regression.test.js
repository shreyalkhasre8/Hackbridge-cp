/**
 * HackBridge Regression, Functional & Security Test Suite
 * Runs with Node.js built-in test runner: node --test tests/*.test.js
 */

import test from 'node:test';
import assert from 'node:assert';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import app from '../backend/src/app.js';
import { dataStore } from '../backend/src/repositories/dataStore.js';

let server;
let baseUrl;

function request(reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    const req = http.request(url, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, raw: data });
        }
      });
    });

    req.on('error', reject);
    if (options.body) {
      req.write(JSON.stringify(options.body));
    }
    req.end();
  });
}

test('HackBridge Regression & Security Verification Suite', async (t) => {
  const testOpFile = path.join(os.tmpdir(), `hackbridge-reg-op-${process.pid}.json`);
  process.env.OPERATIONAL_DATA_FILE = testOpFile;

  await dataStore.init();

  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://localhost:${port}`;
      resolve();
    });
  });

  t.after(() => {
    server.close();
    try { fs.unlinkSync(testOpFile); } catch {}
  });

  await t.test('Demo student & mentor IDs match CSV records and /api/auth/me resolves profile', async () => {
    const stuDemo = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'student' } });
    assert.strictEqual(stuDemo.status, 200);
    assert.strictEqual(stuDemo.body.user.profile_id, 'ST0001');
    assert.strictEqual(stuDemo.body.user.name, 'Nisha Menon');
    assert.strictEqual(stuDemo.body.user.college_id, 'C001');

    const stuMe = await request('/api/auth/me', { headers: { Authorization: `Bearer ${stuDemo.body.token}` } });
    assert.strictEqual(stuMe.status, 200);
    assert.ok(stuMe.body.user.profile, 'Demo student profile must resolve from CSV');

    const menDemo = await request('/api/auth/demo-login', { method: 'POST', body: { role: 'mentor' } });
    assert.strictEqual(menDemo.status, 200);
    assert.strictEqual(menDemo.body.user.profile_id, 'M001');
    assert.strictEqual(menDemo.body.user.name, 'Aarav Gupta');

    const menMe = await request('/api/auth/me', { headers: { Authorization: `Bearer ${menDemo.body.token}` } });
    assert.strictEqual(menMe.status, 200);
    assert.ok(menMe.body.user.profile, 'Demo mentor profile must resolve from CSV');
  });

  await t.test('Public registration blocks admin/college escalation and allows student/mentor', async () => {
    const adminAttempt = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Bad Admin', email: `badadmin_${Date.now()}@test.local`, password: 'Password123', role: 'admin' },
    });
    assert.strictEqual(adminAttempt.status, 403);

    const collegeAttempt = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Bad Organizer', email: `badorg_${Date.now()}@test.local`, password: 'Password123', role: 'college' },
    });
    assert.strictEqual(collegeAttempt.status, 403);

    const ts = Date.now();
    const stuReg = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Reg Student', email: `reg_stu_${ts}@test.local`, password: 'Password123', role: 'student' },
    });
    assert.strictEqual(stuReg.status, 201);
    assert.strictEqual(stuReg.body.user.role, 'student');
    assert.ok(stuReg.body.user.profile_id.startsWith('ST_'));
  });

  await t.test('Student profile ownership enforcement blocks cross-user updates (IDOR fix)', async () => {
    const ts = Date.now();
    const s1 = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Owner Stu', email: `owner_${ts}@test.local`, password: 'Password123', role: 'student' },
    });
    const s2 = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Other Stu', email: `other_${ts}@test.local`, password: 'Password123', role: 'student' },
    });

    const idorAttempt = await request(`/api/students/${s1.body.user.profile_id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${s2.body.token}` },
      body: { branch: 'Hacked Branch' },
    });
    assert.strictEqual(idorAttempt.status, 403);

    const validUpdate = await request(`/api/students/${s1.body.user.profile_id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { branch: 'AI & Data Science', interests: 'AI/ML, FinTech' },
    });
    assert.strictEqual(validUpdate.status, 200);
    assert.strictEqual(validUpdate.body.data.branch, 'AI & Data Science');
    assert.strictEqual(validUpdate.body.data.interests, 'AI/ML, FinTech');

    const skillAdd = await request(`/api/students/${s1.body.user.profile_id}/skills`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { skill_id: 'SK001', proficiency_level: 'Advanced' },
    });
    assert.strictEqual(skillAdd.status, 201);
    assert.ok(skillAdd.body.data.skills.some(sk => sk.skill_id === 'SK001'));
  });

  await t.test('Team creation, join request, RBAC approval, matching pool & mentor decision RBAC', async () => {
    const ts = Date.now();
    const s1 = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Leader Stu', email: `lead_${ts}@test.local`, password: 'Password123', role: 'student' },
    });
    const s2 = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Member Stu', email: `mem_${ts}@test.local`, password: 'Password123', role: 'student' },
    });

    const openHackRes = await request('/api/hackathons?upcoming_only=true&limit=1');
    const openHackId = openHackRes.body.data[0]?.hackathon_id || 'H180';

    const createTeam = await request('/api/teams', {
      method: 'POST',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { team_name: `Test Team ${ts}`, hackathon_id: openHackId },
    });
    assert.strictEqual(createTeam.status, 201);
    const teamId = createTeam.body.data.team_id;

    const applyTeam = await request(`/api/teams/${teamId}/apply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s2.body.token}` },
      body: { message: 'Excited to join!' },
    });
    assert.strictEqual(applyTeam.status, 201);
    const appId = applyTeam.body.data.id;

    const forbiddenDecision = await request(`/api/teams/${teamId}/applications/${appId}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s2.body.token}` },
      body: { decision: 'accepted' },
    });
    assert.strictEqual(forbiddenDecision.status, 403);

    const acceptDecision = await request(`/api/teams/${teamId}/applications/${appId}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { decision: 'accepted' },
    });
    assert.strictEqual(acceptDecision.status, 200);

    const mentorReq = await request('/api/mentors/M002/request', {
      method: 'POST',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { team_id: teamId, message: 'Looking for guidance' },
    });
    assert.strictEqual(mentorReq.status, 201);
    const reqId = mentorReq.body.data.id;

    const stuMentorDecide = await request(`/api/mentors/requests/${reqId}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s1.body.token}` },
      body: { decision: 'accepted' },
    });
    assert.strictEqual(stuMentorDecide.status, 403);
  });

  await t.test('Dataset filters (AI/ML), H001 announcements, T0001 compatibility, mentor scale & DDBMS distributed_join work', async () => {
    const hackFilter = await request('/api/hackathons?domain=AI%2FML');
    assert.strictEqual(hackFilter.status, 200);
    assert.ok(hackFilter.body.data.length > 0, 'AI/ML hackathon filter must return matches');

    const hackDetail = await request('/api/hackathons/H001');
    assert.strictEqual(hackDetail.status, 200);
    assert.ok(hackDetail.body.data.announcements.length > 0, 'H001 must have seeded announcements');

    const compat = await request('/api/hackathons/H001/compatibility/T0001');
    assert.strictEqual(compat.status, 200);
    assert.ok(typeof compat.body.data.overall_compatibility_score === 'number');

    const mentorFilter = await request('/api/mentors?specialization=AI%2FML');
    assert.strictEqual(mentorFilter.status, 200);
    assert.ok(mentorFilter.body.data.length > 0, 'AI/ML mentor filter must return matches');

    const mentorMatch = await request('/api/mentors/match/T0001');
    assert.strictEqual(mentorMatch.status, 200);
    assert.ok(mentorMatch.body.data.length > 0);
    for (const m of mentorMatch.body.data) {
      assert.ok(m.match_score >= 0 && m.match_score <= 100, `Expected 0-100 match_score, got ${m.match_score}`);
      assert.ok(m.skill_proficiency_score >= 0 && m.skill_proficiency_score <= 100, `Expected 0-100 skill score, got ${m.skill_proficiency_score}`);
    }

    const mentorDetail = await request('/api/mentors/M001');
    assert.strictEqual(mentorDetail.status, 200);
    assert.ok(mentorDetail.body.data.assigned_teams.length > 0, 'M001 should have assigned teams');
    for (const team of mentorDetail.body.data.assigned_teams) {
      assert.ok(team.team_id && team.team_id !== 'undefined', 'Assigned team must include valid team_id');
      assert.ok(team.team_name, 'Assigned team must include team_name');
    }

    const ddbmsJoin = await request('/api/ddbms/query', {
      method: 'POST',
      body: { query_type: 'distributed_join' },
    });
    assert.strictEqual(ddbmsJoin.status, 200);
    assert.ok(ddbmsJoin.body.data.total_rows > 0, 'distributed_join must return real joined rows');
  });
});
