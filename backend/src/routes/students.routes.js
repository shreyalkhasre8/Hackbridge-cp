/**
 * HackBridge Student Routes & Profile Management
 */

import { Router } from 'express';
import { dataStore } from '../repositories/dataStore.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

// Calculate student profile completeness score
function getCompleteness(student, skills = [], projects = []) {
  let score = 0;
  const missing = [];

  if (student.student_name) score += 10;
  if (student.college_id) score += 10; else missing.push('College affiliation');
  if (student.branch && student.year) score += 15; else missing.push('Academic branch & year');
  if (student.primary_role) score += 15; else missing.push('Primary technical role');
  if (skills.length >= 3) score += 20; else if (skills.length > 0) score += 10; else missing.push('At least 3 technical skills');
  if (projects.length >= 1) score += 15; else missing.push('Completed projects portfolio');
  if (student.github_available) score += 5; else missing.push('GitHub profile URL');
  if (student.portfolio_available) score += 5; else missing.push('Personal portfolio website');
  if (student.availability_hours_per_week > 0) score += 5; else missing.push('Weekly availability hours');

  return {
    score: Math.min(100, score),
    missing_fields: missing,
    is_complete: missing.length === 0,
  };
}

// GET /api/students
router.get('/', (req, res) => {
  const {
    search = '',
    college_id,
    primary_role,
    experience_level,
    skill,
    page = 1,
    limit = 20,
  } = req.query;

  let results = Array.from(dataStore.students.values());

  if (college_id) {
    results = results.filter(s => s.college_id === college_id);
  }

  if (primary_role) {
    results = results.filter(s => s.primary_role.toLowerCase() === primary_role.toLowerCase());
  }

  if (experience_level) {
    results = results.filter(s => s.experience_level.toLowerCase() === experience_level.toLowerCase());
  }

  if (skill) {
    const matchingStuIds = new Set();
    for (const [stuId, sList] of dataStore.studentSkills.entries()) {
      if (sList.some(sk => sk.skill_name.toLowerCase().includes(skill.toLowerCase()))) {
        matchingStuIds.add(stuId);
      }
    }
    results = results.filter(s => matchingStuIds.has(s.student_id));
  }

  if (search) {
    const q = search.toLowerCase();
    results = results.filter(s =>
      s.student_name.toLowerCase().includes(q) ||
      s.branch.toLowerCase().includes(q) ||
      s.primary_role.toLowerCase().includes(q) ||
      s.city.toLowerCase().includes(q)
    );
  }

  const total = results.length;
  const p = parseInt(page, 10);
  const l = parseInt(limit, 10);
  const startIndex = (p - 1) * l;
  const paginated = results.slice(startIndex, startIndex + l);

  const enhanced = paginated.map(s => {
    const college = dataStore.colleges.get(s.college_id);
    const skills = dataStore.studentSkills.get(s.student_id) || [];
    return {
      ...s,
      college_name: college ? college.college_name : s.college_id,
      college_city: college ? college.city : s.city,
      skills: skills.slice(0, 5),
    };
  });

  res.json({
    success: true,
    data: enhanced,
    pagination: {
      total,
      page: p,
      limit: l,
      total_pages: Math.ceil(total / l),
    },
  });
});

// GET /api/students/catalog/skills
router.get('/catalog/skills', (req, res) => {
  res.json({
    success: true,
    data: Array.from(dataStore.skills.values()),
  });
});

// GET /api/students/:id
router.get('/:id', (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student not found' });
  }

  const college = dataStore.colleges.get(student.college_id);
  const skills = dataStore.studentSkills.get(student.student_id) || [];
  const projects = dataStore.projects.get(student.student_id) || [];
  const participations = dataStore.hackathonParticipation.filter(p => p.student_id === student.student_id);

  // Teams where student is a member
  const memberTeams = [];
  for (const [teamId, members] of dataStore.teamMembers.entries()) {
    const match = members.find(m => m.student_id === student.student_id);
    if (match) {
      const team = dataStore.teams.get(teamId);
      if (team) {
        memberTeams.push({
          ...team,
          assigned_role: match.assigned_role,
          join_status: match.join_status,
          hackathon: dataStore.hackathons.get(team.hackathon_id),
        });
      }
    }
  }

  const completeness = getCompleteness(student, skills, projects);

  res.json({
    success: true,
    data: {
      ...student,
      college_name: college ? college.college_name : student.college_id,
      skills,
      projects,
      participations: participations.map(p => ({
        ...p,
        hackathon_name: dataStore.hackathons.get(p.hackathon_id)?.hackathon_name || p.hackathon_id,
      })),
      teams: memberTeams,
      completeness,
    },
  });
});

// PUT /api/students/:id
router.put('/:id', authenticate, (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }

  // Enforce ownership: only the profile owner or an admin may update this student profile
  if (req.user.role !== 'admin' && req.user.profile_id !== student.student_id) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: You can only edit your own student profile.',
    });
  }

  const {
    student_name,
    branch,
    year,
    cgpa,
    primary_role,
    experience_level,
    interests,
    github_available,
    portfolio_available,
    preferred_team_size,
    availability_hours_per_week,
  } = req.body;

  if (student_name !== undefined) student.student_name = String(student_name).trim();
  if (branch !== undefined) student.branch = String(branch).trim();
  if (year !== undefined) {
    const parsedYear = parseInt(year, 10);
    if (!Number.isNaN(parsedYear) && parsedYear >= 1 && parsedYear <= 5) {
      student.year = parsedYear;
    }
  }
  if (cgpa !== undefined) {
    const parsedCgpa = parseFloat(cgpa);
    if (!Number.isNaN(parsedCgpa) && parsedCgpa >= 0 && parsedCgpa <= 10) {
      student.cgpa = parsedCgpa;
    }
  }
  if (primary_role !== undefined) student.primary_role = String(primary_role).trim();
  if (experience_level !== undefined) student.experience_level = String(experience_level).trim();
  if (interests !== undefined) student.interests = String(interests).trim();
  if (github_available !== undefined) student.github_available = parseInt(github_available, 10) ? 1 : 0;
  if (portfolio_available !== undefined) student.portfolio_available = parseInt(portfolio_available, 10) ? 1 : 0;
  if (preferred_team_size !== undefined) student.preferred_team_size = parseInt(preferred_team_size, 10) || student.preferred_team_size;
  if (availability_hours_per_week !== undefined) {
    student.availability_hours_per_week = parseInt(availability_hours_per_week, 10) || student.availability_hours_per_week;
  }

  dataStore.students.set(student.student_id, student);
  dataStore.markStudentModified(student.student_id);
  dataStore.persistOperationalData();

  const skills = dataStore.studentSkills.get(student.student_id) || [];
  const projects = dataStore.projects.get(student.student_id) || [];
  const completeness = getCompleteness(student, skills, projects);

  res.json({
    success: true,
    message: 'Profile updated successfully',
    data: { ...student, completeness },
  });
});

// POST /api/students/:id/skills
router.post('/:id/skills', authenticate, (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }
  if (req.user.role !== 'admin' && req.user.profile_id !== student.student_id) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: You can only edit your own skills.',
    });
  }

  const { skill_id, skill_name, proficiency_level = 'Intermediate', experience_months = 12 } = req.body;
  let skillDef = skill_id ? dataStore.skills.get(skill_id) : null;
  if (!skillDef && skill_name) {
    skillDef = dataStore.skillsByName.get(String(skill_name).trim().toLowerCase());
  }
  if (!skillDef) {
    return res.status(400).json({ success: false, message: 'Valid skill_id or skill_name is required.' });
  }

  const currentSkills = dataStore.studentSkills.get(student.student_id) || [];
  const existingIdx = currentSkills.findIndex(s => s.skill_id === skillDef.skill_id);
  const entry = {
    skill_id: skillDef.skill_id,
    skill_name: skillDef.skill_name,
    proficiency_level,
    experience_months: parseInt(experience_months, 10) || 12,
  };

  if (existingIdx >= 0) {
    currentSkills[existingIdx] = entry;
  } else {
    currentSkills.push(entry);
  }

  dataStore.studentSkills.set(student.student_id, currentSkills);
  dataStore.markStudentSkillsModified(student.student_id);
  dataStore.persistOperationalData();

  const projects = dataStore.projects.get(student.student_id) || [];
  res.status(201).json({
    success: true,
    message: 'Skill saved successfully.',
    data: {
      skills: currentSkills,
      completeness: getCompleteness(student, currentSkills, projects),
    },
  });
});

// DELETE /api/students/:id/skills/:skillId
router.delete('/:id/skills/:skillId', authenticate, (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }
  if (req.user.role !== 'admin' && req.user.profile_id !== student.student_id) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: You can only edit your own skills.',
    });
  }

  const currentSkills = dataStore.studentSkills.get(student.student_id) || [];
  const nextSkills = currentSkills.filter(s => s.skill_id !== req.params.skillId);
  if (nextSkills.length === currentSkills.length) {
    return res.status(404).json({ success: false, message: 'Skill not found on student profile.' });
  }

  dataStore.studentSkills.set(student.student_id, nextSkills);
  dataStore.markStudentSkillsModified(student.student_id);
  dataStore.persistOperationalData();

  const projects = dataStore.projects.get(student.student_id) || [];
  res.json({
    success: true,
    message: 'Skill removed successfully.',
    data: {
      skills: nextSkills,
      completeness: getCompleteness(student, nextSkills, projects),
    },
  });
});

// POST /api/students/:id/projects
router.post('/:id/projects', authenticate, (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }
  if (req.user.role !== 'admin' && req.user.profile_id !== student.student_id) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: You can only add projects to your own profile.',
    });
  }

  const { project_title, project_domain = 'AI/ML', technology_stack = 'React, Node.js' } = req.body;
  if (!project_title || !String(project_title).trim()) {
    return res.status(400).json({ success: false, message: 'Project title is required.' });
  }

  const currentProjects = dataStore.projects.get(student.student_id) || [];
  const newProject = {
    project_id: `PRJ_${Date.now().toString().slice(-6)}`,
    student_id: student.student_id,
    project_title: String(project_title).trim(),
    project_domain: String(project_domain).trim(),
    technology_stack: String(technology_stack).trim(),
  };

  currentProjects.push(newProject);
  dataStore.projects.set(student.student_id, currentProjects);
  student.projects_completed = currentProjects.length;
  dataStore.students.set(student.student_id, student);
  dataStore.markProjectModified(student.student_id);
  dataStore.markStudentModified(student.student_id);
  dataStore.persistOperationalData();

  const skills = dataStore.studentSkills.get(student.student_id) || [];
  res.status(201).json({
    success: true,
    message: 'Project added successfully.',
    data: {
      project: newProject,
      projects: currentProjects,
      completeness: getCompleteness(student, skills, currentProjects),
    },
  });
});

// GET /api/students/:id/completeness
router.get('/:id/completeness', (req, res) => {
  const student = dataStore.students.get(req.params.id);
  if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

  const skills = dataStore.studentSkills.get(student.student_id) || [];
  const projects = dataStore.projects.get(student.student_id) || [];
  const completeness = getCompleteness(student, skills, projects);

  res.json({
    success: true,
    data: completeness,
  });
});

export default router;
