import mongoose from "mongoose";
import { StudentSchedule } from "../models/academics.js";
import { CourseOffering } from "../models/catalogue.js";
import { ExamDateBallot, ExamDatePoll } from "../models/exam-voting.js";
import { StudentProfile } from "../models/identity.js";

const timeZone = "Africa/Cairo";
const cairoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit",
});
const databaseDay = { $dateToString: { format: "%Y-%m-%d", date: "$$NOW", timezone: timeZone } };
const isId = (id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id);
const isDate = (date) => {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

class PollError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function handle(error, res, next) {
  if (error instanceof PollError) return res.status(error.status).json({ message: error.message });
  return next(error);
}

function publicPoll(poll, coordinator, ownVote, today) {
  const status = poll.state === "open" && poll.closesOn < today ? "closed" : poll.state;
  const canSeeTotals = coordinator || status === "published";
  return {
    id: poll._id,
    offering: poll.offering,
    courseCode: poll.courseCode,
    courseName: poll.courseName,
    termCode: poll.termCode,
    kind: poll.kind,
    closesOn: poll.closesOn,
    status,
    resultDate: poll.resultDate,
    cancellationReason: poll.cancellationReason,
    ownVote,
    options: poll.options.map(({ date, votes }) => canSeeTotals ? { date, votes } : { date }),
  };
}

async function findPublishedOfferings(filter = {}) {
  return CourseOffering.find({ isPublished: true, ...filter })
    .select("course term")
    .populate("course", "code name")
    .populate("term", "code isActive")
    .lean();
}

export async function listExamPolls(req, res, next) {
  try {
    const coordinator = req.user.role === "coordinator";
    let filter = {};
    let student;
    if (!coordinator) {
      student = await StudentProfile.findOne({ user: req.user._id, enrollmentStatus: "active" }).select("_id").lean();
      if (!student) return res.json({ polls: [] });
      const schedules = await StudentSchedule.find({ student: student._id, status: "processed" })
        .select("courses.courseOffering").lean();
      filter = { offering: { $in: schedules.flatMap(schedule => schedule.courses.map(course => course.courseOffering)) } };
    }
    const polls = await ExamDatePoll.find(filter).sort({ createdAt: -1, _id: -1 }).lean();
    const ballots = student
      ? await ExamDateBallot.find({ student: student._id, poll: { $in: polls.map(poll => poll._id) } }).lean()
      : [];
    const votes = new Map(ballots.map(ballot => [String(ballot.poll), ballot.date]));
    const today = cairoDate.format(new Date());
    const offerings = coordinator ? await findPublishedOfferings() : [];
    return res.json({
      polls: polls.map(poll => publicPoll(poll, coordinator, votes.get(String(poll._id)), today)),
      ...(coordinator && {
        offerings: offerings.filter(item => item.course && item.term?.isActive).map(item => ({
          id: item._id, courseCode: item.course.code, courseName: item.course.name, termCode: item.term.code,
        })),
      }),
    });
  } catch (error) {
    return handle(error, res, next);
  }
}

export async function createExamPoll(req, res, next) {
  try {
    const { offering, kind, closesOn, dates } = req.body ?? {};
    if (!isId(offering) || !["midterm", "final"].includes(kind)) {
      throw new PollError(400, "Select a course offering and exam type.");
    }
    if (!isDate(closesOn) || closesOn < cairoDate.format(new Date())) {
      throw new PollError(400, "Set a closing day of today or later in Cairo.");
    }
    if (!Array.isArray(dates) || dates.length < 2 || dates.length > 6
      || new Set(dates).size !== dates.length || !dates.every(date => isDate(date) && date > closesOn)) {
      throw new PollError(400, "Enter two to six distinct exam dates after the closing day.");
    }
    const [item] = await findPublishedOfferings({ _id: offering });
    if (!item?.course || !item.term?.isActive) {
      throw new PollError(400, "Select a published course offering in an active term.");
    }
    const poll = await ExamDatePoll.create({
      offering, kind, closesOn, term: item.term._id, termCode: item.term.code,
      courseCode: item.course.code, courseName: item.course.name,
      options: dates.toSorted().map(date => ({ date, votes: 0 })),
      createdBy: req.user._id,
    });
    return res.status(201).json({ id: poll._id });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: "This offering already has a poll for that exam type." });
    return handle(error, res, next);
  }
}

export async function castExamVote(req, res, next) {
  const { id } = req.params;
  const { date } = req.body ?? {};
  if (!isId(id) || !isDate(date)) return res.status(400).json({ message: "Select a valid exam date." });
  try {
    const recorded = await mongoose.connection.transaction(async session => {
      const poll = await ExamDatePoll.findById(id).session(session).lean();
      const student = await StudentProfile.findOne({ user: req.user._id, enrollmentStatus: "active" })
        .select("_id").session(session).lean();
      const eligible = poll && student && await StudentSchedule.exists({
        student: student._id,
        term: poll.term,
        status: "processed",
        "courses.courseOffering": poll.offering,
      }).session(session);
      if (!eligible) throw new PollError(404, "This poll is unavailable for your registered courses.");
      const ballot = await ExamDateBallot.findOne({ poll: id, student: student._id }).session(session).lean();
      if (ballot) {
        if (ballot.date !== date) throw new PollError(409, "Your vote has already been recorded.");
        return ballot.date;
      }
      if (!poll.options.some(option => option.date === date)) {
        throw new PollError(400, "Select one of the dates in this poll.");
      }
      const updated = await ExamDatePoll.updateOne({
        _id: id,
        state: "open",
        "options.date": date,
        $expr: { $gte: ["$closesOn", databaseDay] },
      }, { $inc: { "options.$.votes": 1 } }, { session });
      if (!updated.modifiedCount) throw new PollError(409, "Voting has closed for this poll.");
      await ExamDateBallot.create([{ poll: id, student: student._id, date }], { session });
      return date;
    });
    return res.json({ ownVote: recorded });
  } catch (error) {
    return handle(error, res, next);
  }
}

export async function resolveExamPoll(req, res, next) {
  try {
    const { id } = req.params;
    const { date, reason } = req.body ?? {};
    if (!isId(id)) throw new PollError(400, "Select a valid poll.");
    const poll = await ExamDatePoll.findById(id).lean();
    if (!poll) throw new PollError(404, "Poll not found.");
    const resolution = { resolvedBy: req.user._id, resolvedAt: new Date() };
    const filter = { _id: id, state: "open" };
    if (reason !== undefined) {
      if (date !== undefined || typeof reason !== "string" || !reason.trim() || reason.trim().length > 300) {
        throw new PollError(400, "Enter a cancellation reason of up to 300 characters.");
      }
      Object.assign(resolution, { state: "cancelled", current: false, cancellationReason: reason.trim() });
    } else {
      if (poll.state !== "open" || poll.closesOn >= cairoDate.format(new Date())) {
        throw new PollError(409, "Publish a result after voting closes.");
      }
      const highest = Math.max(...poll.options.map(option => option.votes));
      if (highest === 0) throw new PollError(409, "No votes were cast. Cancel this poll to open a new one.");
      if (!poll.options.some(option => option.date === date && option.votes === highest)) {
        throw new PollError(400, "Select a date with the most votes.");
      }
      filter.$expr = { $lt: ["$closesOn", databaseDay] };
      // Guard the tally used to pick the winner if a last-minute ballot committed meanwhile.
      filter.options = poll.options;
      Object.assign(resolution, { state: "published", resultDate: date });
    }
    const updated = await ExamDatePoll.updateOne(filter, { $set: resolution });
    if (!updated.modifiedCount) throw new PollError(409, "The poll changed. Reload it before trying again.");
    return res.json({ status: resolution.state });
  } catch (error) {
    return handle(error, res, next);
  }
}
