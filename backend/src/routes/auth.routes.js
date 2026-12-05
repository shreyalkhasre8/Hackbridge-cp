/**
 * HackBridge Authentication Routes
 */

import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { dataStore } from '../repositories/dataStore.js';
import { authenticate } from '../middleware/auth.js';
import { JWT_SECRET } from '../config/security.js';

const router = Router();
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const ALLOWED_PUBLIC_ROLES = ['student', 'mentor'];

function generateToken(user) {
  return jwt.sign(
    {
      user_id: user.user_id,
      email: user.email,
      role: user.role,
      name: user.name,
      profile_id: user.profile_id,
      college_id: user.college_id,
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

// POST /api/auth/register
router.post('/register', async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      role = 'student',
      college_id = 'C001',
      branch,
      year,
      specialization = 'Web Development',
      industry = 'Software Services',
      years_of_experience = 5,
    } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, and password are required fields.',
      });
    }

    const cleanName = String(name).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.',
      });
    }

    if (String(password).length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
      });
    }

    const requestedRole = String(role).trim().toLowerCase();
    if (!ALLOWED_PUBLIC_ROLES.includes(requestedRole)) {
      return res.status(403).json({
        success: false,
        message: 'Public registration is limited to student and mentor accounts.',
      });
    }

    if (dataStore.users.has(cleanEmail)) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email address already exists.',
      });
    }

    const password_hash = await bcrypt.hash(password, 10);
    const userId = `USR_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const resolvedCollegeId = dataStore.colleges.has(college_id) ? college_id : 'C001';
    const collegeInfo = dataStore.colleges.get(resolvedCollegeId);

    let profileId = null;
    if (requestedRole === 'student') {
      profileId = `ST_${Date.now().toString().slice(-7)}`;
      dataStore.students.set(profileId, {
        student_id: profileId,
        student_name: cleanName,
        college_id: resolvedCollegeId,
        branch: branch || 'Computer Science',
        year: parseInt(year, 10) || 3,
        cgpa: 8.5,
        city: collegeInfo?.city || 'Pune',
        state: collegeInfo?.state || 'Maharashtra',
        primary_role: 'Full Stack Developer',
        experience_level: 'Intermediate',
        interests: '',
        hackathons_participated: 0,
        hackathons_won: 0,
        projects_completed: 0,
        github_available: 1,
        portfolio_available: 0,
        preferred_team_size: 4,
        availability_hours_per_week: 15,
      });
      dataStore.markStudentModified(profileId);
    } else if (requestedRole === 'mentor') {
      profileId = `M_${Date.now().toString().slice(-7)}`;
      dataStore.mentors.set(profileId, {
        mentor_id: profileId,
        mentor_name: cleanName,
        specialization,
        years_of_experience: parseInt(years_of_experience, 10) || 5,
        industry,
        max_teams: 3,
        rating: 4.5,
      });
      dataStore.markMentorModified(profileId);
    }

    const newUser = {
      user_id: userId,
      name: cleanName,
      email: cleanEmail,
      password_hash,
      role: requestedRole,
      profile_id: profileId,
      college_id: resolvedCollegeId,
      created_at: new Date().toISOString(),
    };

    dataStore.users.set(cleanEmail, newUser);
    dataStore.persistOperationalData();

    const token = generateToken(newUser);

    res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      token,
      user: {
        user_id: newUser.user_id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        profile_id: newUser.profile_id,
        college_id: newUser.college_id,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required.',
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = dataStore.users.get(cleanEmail);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password credentials.',
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password credentials.',
      });
    }

    const token = generateToken(user);

    res.json({
      success: true,
      message: 'Login successful.',
      token,
      user: {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        role: user.role,
        profile_id: user.profile_id,
        college_id: user.college_id,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/demo-login
// 1-Click login for testing student, mentor, organizer, and admin personas
router.post('/demo-login', async (req, res, next) => {
  try {
    const { role = 'student' } = req.body;
    const roleEmailMap = {
      student: 'student@hackbridge.edu',
      mentor: 'mentor@hackbridge.edu',
      college: 'organizer@hackbridge.edu',
      organizer: 'organizer@hackbridge.edu',
      admin: 'admin@hackbridge.edu',
    };

    const targetEmail = roleEmailMap[role] || roleEmailMap.student;
    const user = dataStore.users.get(targetEmail);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: `Demo account for role "${role}" not configured.`,
      });
    }

    const token = generateToken(user);

    res.json({
      success: true,
      message: `Signed in as Demo ${user.role.toUpperCase()}`,
      token,
      user: {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        role: user.role,
        profile_id: user.profile_id,
        college_id: user.college_id,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = dataStore.users.get(req.user.email);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User profile not found.',
      });
    }

    let profileDetails = null;
    if (user.role === 'student' && user.profile_id) {
      profileDetails = dataStore.students.get(user.profile_id);
    } else if (user.role === 'mentor' && user.profile_id) {
      profileDetails = dataStore.mentors.get(user.profile_id);
    } else if (user.role === 'college' && user.college_id) {
      profileDetails = dataStore.colleges.get(user.college_id);
    }

    res.json({
      success: true,
      user: {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        role: user.role,
        profile_id: user.profile_id,
        college_id: user.college_id,
        profile: profileDetails,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
