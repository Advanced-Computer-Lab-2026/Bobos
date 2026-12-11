import mongoose from 'mongoose';
import { StudentTermStanding } from '../models/academics.js';
import { AcademicTerm } from '../models/catalogue.js';
import { requireFreeTermReservationTimes, withRoomCalendar } from '../services/room-reservations.js';
import { StudentProfile } from '../models/identity.js';
import { ACADEMIC_STANDINGS } from '../models/shared.js';
import { probationWarningsEnabled, sendProbationWarnings } from '../services/probation-warnings.js';

const termFields = [
  'code', 'academicYear', 'season', 'termStart', 'termEnd',
  'teachingStart', 'teachingEnd', 'registrationStart', 'registrationEnd',
  'advisingDeadline', 'wholeScheduleSwapDeadline',
   'isActive',

   
];

export const  createAcademicTerm = async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ message: 'Request body must be a JSON object' });
    }

    const unknown = Object.keys(req.body).filter(field => !termFields.includes(field));
    if (unknown.length) return res.status(400).json({ message: `Unknown field(s): ${unknown.join(', ')}` });

    const term = await AcademicTerm.create(req.body);
    res.status(201).json(term);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'An academic term with this code or year and season already exists' });
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: error.message });
    }
    res.status(500).json({ message: error.message });
  }
  
};

export const updateAcademicTerm = async (req, res) => {
  try {
    const { id } = req.params;
    if (typeof id !== 'string' || !id.trim()) return res.status(400).json({ message: 'Academic term code or ID is required' });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ message: 'Request body must be a JSON object' });
    }

    const unknown = Object.keys(req.body).filter(field => !termFields.includes(field));
    if (unknown.length) return res.status(400).json({ message: `Unknown field(s): ${unknown.join(', ')}` });
    if (!Object.keys(req.body).length) return res.status(400).json({ message: 'Provide at least one field to update' });

    const identifier = id.trim();
    const changesTeachingDates = Object.hasOwn(req.body, 'teachingStart') || Object.hasOwn(req.body, 'teachingEnd');
    const update = async (session = null) => {
      const query = mongoose.isValidObjectId(identifier)
        ? AcademicTerm.findById(identifier)
        : AcademicTerm.findOne({ code: identifier });
      const term = await query.session(session);
      if (!term) return null;
      Object.assign(term, req.body);
      if (changesTeachingDates) {
        await term.validate();
        await requireFreeTermReservationTimes(term, session);
      }
      await term.save({ session });
      return term;
    };
    const term = changesTeachingDates ? await withRoomCalendar(update) : await update();
    if (!term) return res.status(404).json({ message: 'Academic term not found' });
    res.json(term);
  } catch (error) {
    if (error.roomReservationConflict) return res.status(409).json({ message: error.message });
    if (error.code === 11000) return res.status(409).json({ message: 'An academic term with this code or year and season already exists' });
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: error.message });
    }
    res.status(500).json({ message: error.message });
  }
};

export const listAcademicTerms = async (req, res) => {
  try {
    const terms = await AcademicTerm.find().sort({ termStart: -1 });
    res.json(terms);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getAcademicTermById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Invalid academic term ID' });
    const term = await AcademicTerm.findById(id);
    if (!term) return res.status(404).json({ message: 'Academic term not found' });
    res.json(term);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export async function recordStudentTermStanding(req, res, next) {
  const { body } = req;
  if (!body || Array.isArray(body) || Object.keys(body).length !== 1 || !ACADEMIC_STANDINGS.includes(body.academicStanding)) {
    return res.status(400).json({ message: 'Provide academicStanding as probation or goodAcademicStanding.' });
  }

  const termId = req.params.id.trim();
  const studentId = req.params.studentId.trim();
  const termFilter = mongoose.isValidObjectId(termId) ? { _id: termId } : { code: termId };
  const studentFilter = mongoose.isValidObjectId(studentId) ? { _id: studentId } : { studentId };
  try {
    const [term, student] = await Promise.all([
      AcademicTerm.findOne(termFilter).select('_id').lean(),
      StudentProfile.findOne(studentFilter).select('_id').lean(),
    ]);
    if (!term) return res.status(404).json({ message: 'Academic term not found.' });
    if (!student) return res.status(404).json({ message: 'Student not found.' });

    const standing = await StudentTermStanding.findOneAndUpdate(
      { student: student._id, term: term._id },
      { $set: { academicStanding: body.academicStanding, calculatedAt: new Date() } },
      { upsert: true, returnDocument: 'after', runValidators: true },
    );
    let warningEmailStatus;
    if (probationWarningsEnabled()) {
      try {
        const { sent, failed } = await sendProbationWarnings({ studentId: student._id });
        if (sent) warningEmailStatus = 'sent';
        if (failed) warningEmailStatus = 'failed';
      } catch (error) {
        console.error('Could not check probation warning after recording a standing:', error.name);
        warningEmailStatus = 'pending';
      }
    }
    return res.json({ standing, warningEmailStatus });
  } catch (error) {
    return next(error);
  }
}
