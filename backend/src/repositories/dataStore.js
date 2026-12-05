/**
 * HackBridge In-Memory Relational Data Store
 * Loads and indexes the synthetic dataset from data/raw CSVs and provides
 * fast relational joins, queries, and operational tables.
 */

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../../../data/raw');
const DEFAULT_OP_DATA_FILE = path.resolve(__dirname, '../../../data/operational.json');

function getOpDataFile() {
  return process.env.OPERATIONAL_DATA_FILE
    ? path.resolve(process.env.OPERATIONAL_DATA_FILE)
    : DEFAULT_OP_DATA_FILE;
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

function readCsv(filename) {
  return new Promise((resolve, reject) => {
    const filePath = path.join(DATA_DIR, filename);
    if (!fs.existsSync(filePath)) {
      return resolve([]);
    }
    const results = [];
    let headers = null;
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath, { encoding: 'utf-8' }),
      crlfDelay: Infinity,
    });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const parsed = parseCsvLine(trimmed);
      if (!headers) {
        headers = parsed;
      } else {
        const obj = {};
        for (let i = 0; i < headers.length; i++) {
          obj[headers[i]] = parsed[i] !== undefined ? parsed[i] : '';
        }
        results.push(obj);
      }
    });
    rl.on('close', () => resolve(results));
    rl.on('error', reject);
  });
}

class DataStore {
  constructor() {
    this.isLoaded = false;
    // Relational Tables
    this.colleges = new Map();
    this.skills = new Map();
    this.skillsByName = new Map();
    this.students = new Map();
    this.studentSkills = new Map(); // student_id -> [{ skill_id, proficiency_level, experience_months }]
    this.hackathons = new Map();
    this.hackathonRequiredSkills = new Map(); // hackathon_id -> [{ skill_id, importance_weight }]
    this.teams = new Map();
    this.teamMembers = new Map(); // team_id -> [{ student_id, assigned_role, join_status }]
    this.mentors = new Map();
    this.mentorSkills = new Map(); // mentor_id -> [{ skill_id, proficiency_score }]
    this.teamMentorMapping = new Map(); // team_id -> [{ mentor_id, mentor_team_match_score }]
    this.projects = new Map(); // student_id -> [projects]
    this.hackathonParticipation = [];
    this.teamCompatibility = new Map(); // `${team_id}_${hackathon_id}` -> compatibility

    // Operational Tables
    this.users = new Map();
    this.teamApplications = [];
    this.teamInvitations = [];
    this.hackathonApplications = [];
    this.mentorshipRequests = [];
    this.notifications = [];
    this.announcements = [];
    this.matchingPool = new Map(); // student_id -> pool entry
    this.auditLogs = [];

    // Dirty tracking for relational entities modified or created at runtime
    this.modifiedStudentIds = new Set();
    this.modifiedStudentSkillIds = new Set();
    this.modifiedProjectIds = new Set();
    this.modifiedMentorIds = new Set();
    this.modifiedTeamIds = new Set();
    this.modifiedTeamMemberIds = new Set();
    this.modifiedHackathonIds = new Set();
    this.modifiedHackathonSkillIds = new Set();
    this.modifiedTeamMentorIds = new Set();
  }

  markStudentModified(studentId) {
    if (studentId) this.modifiedStudentIds.add(studentId);
  }

  markStudentSkillsModified(studentId) {
    if (studentId) this.modifiedStudentSkillIds.add(studentId);
  }

  markProjectModified(studentId) {
    if (studentId) this.modifiedProjectIds.add(studentId);
  }

  markMentorModified(mentorId) {
    if (mentorId) this.modifiedMentorIds.add(mentorId);
  }

  markTeamModified(teamId) {
    if (teamId) this.modifiedTeamIds.add(teamId);
  }

  markTeamMemberModified(teamId) {
    if (teamId) this.modifiedTeamMemberIds.add(teamId);
  }

  markHackathonModified(hackathonId) {
    if (hackathonId) this.modifiedHackathonIds.add(hackathonId);
  }

  markHackathonSkillsModified(hackathonId) {
    if (hackathonId) this.modifiedHackathonSkillIds.add(hackathonId);
  }

  markTeamMentorModified(teamId) {
    if (teamId) this.modifiedTeamMentorIds.add(teamId);
  }

  async init() {
    if (this.isLoaded) return;
    console.log('[DataStore] Loading HackBridge datasets from data/raw...');

    const [
      collegesData,
      skillsData,
      studentsData,
      studentSkillsData,
      hackathonsData,
      hrsData,
      teamsData,
      teamMembersData,
      mentorsData,
      mentorSkillsData,
      tmmData,
      projectsData,
      participationData,
      compatibilityData,
    ] = await Promise.all([
      readCsv('colleges.csv'),
      readCsv('skills.csv'),
      readCsv('students.csv'),
      readCsv('student_skills.csv'),
      readCsv('hackathons.csv'),
      readCsv('hackathon_required_skills.csv'),
      readCsv('teams.csv'),
      readCsv('team_members.csv'),
      readCsv('mentors.csv'),
      readCsv('mentor_skills.csv'),
      readCsv('team_mentor_mapping.csv'),
      readCsv('projects.csv'),
      readCsv('hackathon_participation.csv'),
      readCsv('team_hackathon_compatibility.csv'),
    ]);

    // Index Colleges
    for (const c of collegesData) {
      this.colleges.set(c.college_id, c);
    }

    // Index Skills
    for (const s of skillsData) {
      this.skills.set(s.skill_id, s);
      this.skillsByName.set(s.skill_name.toLowerCase(), s);
    }

    // Index Students
    for (const s of studentsData) {
      this.students.set(s.student_id, {
        ...s,
        year: parseInt(s.year, 10),
        cgpa: parseFloat(s.cgpa),
        hackathons_participated: parseInt(s.hackathons_participated, 10) || 0,
        hackathons_won: parseInt(s.hackathons_won, 10) || 0,
        projects_completed: parseInt(s.projects_completed, 10) || 0,
        github_available: parseInt(s.github_available, 10) || 0,
        portfolio_available: parseInt(s.portfolio_available, 10) || 0,
        preferred_team_size: parseInt(s.preferred_team_size, 10) || 4,
        availability_hours_per_week: parseInt(s.availability_hours_per_week, 10) || 15,
      });
    }

    // Index Student Skills
    for (const ss of studentSkillsData) {
      if (!this.studentSkills.has(ss.student_id)) {
        this.studentSkills.set(ss.student_id, []);
      }
      this.studentSkills.get(ss.student_id).push({
        skill_id: ss.skill_id,
        skill_name: this.skills.get(ss.skill_id)?.skill_name || ss.skill_id,
        proficiency_level: ss.proficiency_level,
        experience_months: parseInt(ss.experience_months, 10) || 6,
      });
    }

    // Index Hackathons
    for (const h of hackathonsData) {
      this.hackathons.set(h.hackathon_id, {
        ...h,
        team_min_size: parseInt(h.team_min_size, 10),
        team_max_size: parseInt(h.team_max_size, 10),
        prize_pool: parseFloat(h.prize_pool) || 0,
      });
    }

    // Index Hackathon Required Skills
    for (const hrs of hrsData) {
      if (!this.hackathonRequiredSkills.has(hrs.hackathon_id)) {
        this.hackathonRequiredSkills.set(hrs.hackathon_id, []);
      }
      this.hackathonRequiredSkills.get(hrs.hackathon_id).push({
        skill_id: hrs.skill_id,
        skill_name: this.skills.get(hrs.skill_id)?.skill_name || hrs.skill_id,
        importance_weight: parseFloat(hrs.importance_weight) || 1.0,
      });
    }

    // Index Teams
    for (const t of teamsData) {
      this.teams.set(t.team_id, {
        ...t,
        team_size: parseInt(t.team_size, 10),
        experience_score: parseFloat(t.experience_score) || 0,
        skill_diversity_score: parseFloat(t.skill_diversity_score) || 0,
      });
    }

    // Index Team Members
    for (const tm of teamMembersData) {
      if (!this.teamMembers.has(tm.team_id)) {
        this.teamMembers.set(tm.team_id, []);
      }
      this.teamMembers.get(tm.team_id).push(tm);
    }

    // Index Mentors
    for (const m of mentorsData) {
      this.mentors.set(m.mentor_id, {
        ...m,
        years_of_experience: parseInt(m.years_of_experience, 10),
        max_teams: parseInt(m.max_teams, 10),
        rating: parseFloat(m.rating),
      });
    }

    // Index Mentor Skills
    for (const ms of mentorSkillsData) {
      if (!this.mentorSkills.has(ms.mentor_id)) {
        this.mentorSkills.set(ms.mentor_id, []);
      }
      this.mentorSkills.get(ms.mentor_id).push({
        skill_id: ms.skill_id,
        skill_name: this.skills.get(ms.skill_id)?.skill_name || ms.skill_id,
        proficiency_score: parseFloat(ms.proficiency_score) || 1.0,
      });
    }

    // Index Team Mentor Mapping
    for (const tm of tmmData) {
      if (!this.teamMentorMapping.has(tm.team_id)) {
        this.teamMentorMapping.set(tm.team_id, []);
      }
      this.teamMentorMapping.get(tm.team_id).push({
        team_id: tm.team_id,
        mentor_id: tm.mentor_id,
        mentor_team_match_score: parseFloat(tm.mentor_team_match_score),
      });
    }

    // Index Projects
    for (const p of projectsData) {
      if (!this.projects.has(p.student_id)) {
        this.projects.set(p.student_id, []);
      }
      this.projects.get(p.student_id).push(p);
    }

    // Index Hackathon Participation
    this.hackathonParticipation = participationData.map(p => ({
      ...p,
      performance_score: parseFloat(p.performance_score) || 0,
    }));

    // Index Compatibility
    for (const c of compatibilityData) {
      const key = `${c.team_id}_${c.hackathon_id}`;
      this.teamCompatibility.set(key, {
        ...c,
        skill_match_percentage: parseFloat(c.skill_match_percentage) || 0,
        experience_match_percentage: parseFloat(c.experience_match_percentage) || 0,
        domain_match_percentage: parseFloat(c.domain_match_percentage) || 0,
        team_completeness_percentage: parseFloat(c.team_completeness_percentage) || 0,
        overall_compatibility_score: parseFloat(c.overall_compatibility_score) || 0,
        recommended: parseInt(c.recommended, 10) || 0,
      });
    }

    // Seed Operational Data & Demo Users
    await this.seedOperationalData();

    this.isLoaded = true;
    console.log(`[DataStore] Successfully loaded:
      - ${this.colleges.size} colleges
      - ${this.skills.size} skills
      - ${this.students.size} students
      - ${studentSkillsData.length} student skills
      - ${this.hackathons.size} hackathons
      - ${this.teams.size} teams
      - ${teamMembersData.length} team members
      - ${this.mentors.size} mentors
      - ${projectsData.length} projects
      - ${this.teamCompatibility.size} compatibility calculations
      - ${this.users.size} operational users seeded
    `);
  }

  normalizeLegacyIds() {
    const idMap = {
      STU0001: 'ST0001',
      MEN001: 'M001',
      COL001: 'C001',
      TEAM0001: 'T0001',
      HACK001: 'H001',
      HACK002: 'H002',
      HACK005: 'H005',
    };

    for (const u of this.users.values()) {
      if (idMap[u.profile_id]) u.profile_id = idMap[u.profile_id];
      if (idMap[u.college_id]) u.college_id = idMap[u.college_id];
      if (u.user_id === 'USR_STUDENT_01') {
        const stuName = this.students.get(u.profile_id)?.student_name;
        if (stuName) u.name = stuName;
      }
      if (u.user_id === 'USR_MENTOR_01') {
        const mentorName = this.mentors.get(u.profile_id)?.mentor_name;
        if (mentorName) u.name = mentorName;
      }
    }

    for (const ann of this.announcements) {
      if (idMap[ann.hackathon_id]) ann.hackathon_id = idMap[ann.hackathon_id];
    }

    for (const notif of this.notifications) {
      if (notif.link === '/teams/TEAM0001') notif.link = '/teams/T0001';
      if (notif.link === '/hackathons/HACK001') notif.link = '/hackathons/H001';
    }
  }

  async seedOperationalData() {
    // Load persisted operational state if operational.json exists
    const opDataFile = getOpDataFile();
    if (fs.existsSync(opDataFile)) {
      try {
        const raw = fs.readFileSync(opDataFile, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed.users) {
          for (const u of parsed.users) this.users.set(u.email, u);
        }
        if (parsed.teamApplications) this.teamApplications = parsed.teamApplications;
        if (parsed.teamInvitations) this.teamInvitations = parsed.teamInvitations;
        if (parsed.hackathonApplications) this.hackathonApplications = parsed.hackathonApplications;
        if (parsed.mentorshipRequests) this.mentorshipRequests = parsed.mentorshipRequests;
        if (parsed.notifications) this.notifications = parsed.notifications;
        if (parsed.announcements) this.announcements = parsed.announcements;
        if (parsed.matchingPool) {
          for (const m of parsed.matchingPool) this.matchingPool.set(m.student_id, m);
        }
        if (parsed.auditLogs) this.auditLogs = parsed.auditLogs;

        if (parsed.operationalStudents) {
          for (const [id, stu] of Object.entries(parsed.operationalStudents)) {
            this.students.set(id, stu);
            this.modifiedStudentIds.add(id);
          }
        }
        if (parsed.operationalStudentSkills) {
          for (const [id, skills] of Object.entries(parsed.operationalStudentSkills)) {
            this.studentSkills.set(id, skills);
            this.modifiedStudentSkillIds.add(id);
          }
        }
        if (parsed.operationalProjects) {
          for (const [id, proj] of Object.entries(parsed.operationalProjects)) {
            this.projects.set(id, proj);
            this.modifiedProjectIds.add(id);
          }
        }
        if (parsed.operationalMentors) {
          for (const [id, m] of Object.entries(parsed.operationalMentors)) {
            this.mentors.set(id, m);
            this.modifiedMentorIds.add(id);
          }
        }
        if (parsed.operationalTeams) {
          for (const [id, t] of Object.entries(parsed.operationalTeams)) {
            this.teams.set(id, t);
            this.modifiedTeamIds.add(id);
          }
        }
        if (parsed.operationalTeamMembers) {
          for (const [id, members] of Object.entries(parsed.operationalTeamMembers)) {
            this.teamMembers.set(id, members);
            this.modifiedTeamMemberIds.add(id);
          }
        }
        if (parsed.operationalHackathons) {
          for (const [id, h] of Object.entries(parsed.operationalHackathons)) {
            this.hackathons.set(id, h);
            this.modifiedHackathonIds.add(id);
          }
        }
        if (parsed.operationalHackathonSkills) {
          for (const [id, skills] of Object.entries(parsed.operationalHackathonSkills)) {
            this.hackathonRequiredSkills.set(id, skills);
            this.modifiedHackathonSkillIds.add(id);
          }
        }
        if (parsed.operationalTeamMentorMappings) {
          for (const [id, mappings] of Object.entries(parsed.operationalTeamMentorMappings)) {
            this.teamMentorMapping.set(id, mappings.map(m => ({ ...m, team_id: m.team_id || id })));
            this.modifiedTeamMentorIds.add(id);
          }
        }
      } catch (e) {
        console.warn('[DataStore] Could not read operational.json, creating fresh seed:', e.message);
      }
    }

    // Ensure Demo Accounts Exist with Canonical CSV IDs (ST0001, M001, C001)
    const demoPassword = process.env.DEMO_PASSWORD || 'Demo@123';
    const demoPasswordHash = await bcrypt.hash(demoPassword, 10);

    const demoUsers = [
      {
        user_id: 'USR_STUDENT_01',
        name: this.students.get('ST0001')?.student_name || 'Nisha Menon',
        email: 'student@hackbridge.edu',
        password_hash: demoPasswordHash,
        role: 'student',
        profile_id: 'ST0001',
        college_id: 'C001',
        created_at: new Date().toISOString(),
      },
      {
        user_id: 'USR_MENTOR_01',
        name: this.mentors.get('M001')?.mentor_name || 'Aarav Gupta',
        email: 'mentor@hackbridge.edu',
        password_hash: demoPasswordHash,
        role: 'mentor',
        profile_id: 'M001',
        college_id: 'C001',
        created_at: new Date().toISOString(),
      },
      {
        user_id: 'USR_COLLEGE_01',
        name: 'IIT Bombay Dean of Academics',
        email: 'organizer@hackbridge.edu',
        password_hash: demoPasswordHash,
        role: 'college',
        profile_id: 'C001',
        college_id: 'C001',
        created_at: new Date().toISOString(),
      },
      {
        user_id: 'USR_ADMIN_01',
        name: 'HackBridge Platform Administrator',
        email: 'admin@hackbridge.edu',
        password_hash: demoPasswordHash,
        role: 'admin',
        profile_id: 'ADMIN001',
        college_id: null,
        created_at: new Date().toISOString(),
      },
    ];

    for (const u of demoUsers) {
      if (!this.users.has(u.email)) {
        this.users.set(u.email, u);
      }
    }

    // Seed Initial Announcements with canonical CSV hackathon IDs (H001, H002, H005)
    if (this.announcements.length === 0) {
      this.announcements = [
        {
          id: 'ANN001',
          hackathon_id: 'H001',
          title: 'AI/ML Sprint 001: Mentorship Sessions Open',
          content: 'Verified industry mentors from top tech companies are now accepting team mentorship requests. Connect early to prepare your architecture.',
          author: 'Pune Innovation Collective 1',
          pinned: 1,
          created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
        },
        {
          id: 'ANN002',
          hackathon_id: 'H002',
          title: 'Registration Deadline Extended by 48 Hours',
          content: 'Due to overwhelming requests from participating colleges across Karnataka and Maharashtra, team submissions remain open until midnight Friday.',
          author: 'National Hackathon Council',
          pinned: 0,
          created_at: new Date(Date.now() - 4 * 86400000).toISOString(),
        },
        {
          id: 'ANN003',
          hackathon_id: 'H005',
          title: 'Problem Statements & Evaluation Rubric Published',
          content: 'Tracks include FinTech AI, Healthcare IoT, and Decentralized Identity. Review the submission guidelines and API endpoints in the event brochure.',
          author: 'BITS Pilani Center for Entrepreneurship',
          pinned: 1,
          created_at: new Date(Date.now() - 6 * 86400000).toISOString(),
        },
      ];
    }

    // Seed notifications for student & mentor with canonical IDs
    if (this.notifications.length === 0) {
      this.notifications = [
        {
          id: 'NOTIF_001',
          user_id: 'USR_STUDENT_01',
          title: 'Team Application Update',
          message: 'Your application to join "Byte Crafters 001" for AI/ML Sprint 001 has been accepted!',
          type: 'team_accepted',
          link: '/teams/T0001',
          is_read: 0,
          created_at: new Date(Date.now() - 3600000 * 2).toISOString(),
        },
        {
          id: 'NOTIF_002',
          user_id: 'USR_STUDENT_01',
          title: 'New High Compatibility Hackathon',
          message: 'AI/ML Sprint 001 has a strong match with your team skills. Check eligibility details.',
          type: 'hackathon_recommendation',
          link: '/hackathons/H001',
          is_read: 0,
          created_at: new Date(Date.now() - 3600000 * 12).toISOString(),
        },
        {
          id: 'NOTIF_003',
          user_id: 'USR_MENTOR_01',
          title: 'New Mentorship Request',
          message: 'Team "Byte Crafters 001" requested your guidance for Cloud & Distributed Systems track.',
          type: 'mentorship_request',
          link: '/mentor/dashboard',
          is_read: 0,
          created_at: new Date(Date.now() - 3600000 * 4).toISOString(),
        },
      ];
    }

    // Normalize any legacy demo IDs (STU0001 -> ST0001, MEN001 -> M001, etc.)
    this.normalizeLegacyIds();

    this.persistOperationalData();
  }

  persistOperationalData() {
    try {
      const operationalStudents = {};
      for (const id of this.modifiedStudentIds) {
        if (this.students.has(id)) operationalStudents[id] = this.students.get(id);
      }

      const operationalStudentSkills = {};
      for (const id of this.modifiedStudentSkillIds) {
        if (this.studentSkills.has(id)) operationalStudentSkills[id] = this.studentSkills.get(id);
      }

      const operationalProjects = {};
      for (const id of this.modifiedProjectIds) {
        if (this.projects.has(id)) operationalProjects[id] = this.projects.get(id);
      }

      const operationalMentors = {};
      for (const id of this.modifiedMentorIds) {
        if (this.mentors.has(id)) operationalMentors[id] = this.mentors.get(id);
      }

      const operationalTeams = {};
      for (const id of this.modifiedTeamIds) {
        if (this.teams.has(id)) operationalTeams[id] = this.teams.get(id);
      }

      const operationalTeamMembers = {};
      for (const id of this.modifiedTeamMemberIds) {
        if (this.teamMembers.has(id)) operationalTeamMembers[id] = this.teamMembers.get(id);
      }

      const operationalHackathons = {};
      for (const id of this.modifiedHackathonIds) {
        if (this.hackathons.has(id)) operationalHackathons[id] = this.hackathons.get(id);
      }

      const operationalHackathonSkills = {};
      for (const id of this.modifiedHackathonSkillIds) {
        if (this.hackathonRequiredSkills.has(id)) operationalHackathonSkills[id] = this.hackathonRequiredSkills.get(id);
      }

      const operationalTeamMentorMappings = {};
      for (const id of this.modifiedTeamMentorIds) {
        if (this.teamMentorMapping.has(id)) operationalTeamMentorMappings[id] = this.teamMentorMapping.get(id);
      }

      const data = {
        users: Array.from(this.users.values()),
        teamApplications: this.teamApplications,
        teamInvitations: this.teamInvitations,
        hackathonApplications: this.hackathonApplications,
        mentorshipRequests: this.mentorshipRequests,
        notifications: this.notifications,
        announcements: this.announcements,
        matchingPool: Array.from(this.matchingPool.values()),
        auditLogs: this.auditLogs.slice(-500),
        operationalStudents,
        operationalStudentSkills,
        operationalProjects,
        operationalMentors,
        operationalTeams,
        operationalTeamMembers,
        operationalHackathons,
        operationalHackathonSkills,
        operationalTeamMentorMappings,
      };
      const opDataFile = getOpDataFile();
      fs.mkdirSync(path.dirname(opDataFile), { recursive: true });
      fs.writeFileSync(opDataFile, JSON.stringify(data, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[DataStore] Error saving operational data:', e.message);
    }
  }
}

export const dataStore = new DataStore();
