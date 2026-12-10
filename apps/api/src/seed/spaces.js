import { StudySpace } from "../models/spaces.js";

// Local fixtures for the space booking grid: four rooms in the main building and
// three courts in the sports hall. Rooms follow the teaching week; the courts
// also open on Friday. Running the seed again updates the same records by name.
const SPACES = [
  {
    name: "Room 2.14", kind: "room", building: "Main building", floor: "2nd floor", capacity: 8,
    features: ["Projector", "Whiteboard"], openMinute: 8 * 60, closeMinute: 20 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"],
  },
  {
    name: "Room 2.15", kind: "room", building: "Main building", floor: "2nd floor", capacity: 6,
    features: ["Whiteboard", "Video call kit"], openMinute: 8 * 60, closeMinute: 20 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"],
  },
  {
    name: "Room 3.02", kind: "room", building: "Main building", floor: "3rd floor", capacity: 12,
    features: ["Projector", "Whiteboard", "Conference table"], openMinute: 9 * 60, closeMinute: 18 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"],
  },
  {
    name: "Study room 1.04", kind: "room", building: "Library", floor: "Ground floor", capacity: 4,
    features: ["Whiteboard"], openMinute: 8 * 60, closeMinute: 22 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"],
  },
  {
    name: "Court 1 · football", kind: "court", building: "Sports hall", floor: "Outdoor pitch", capacity: 14,
    features: ["Floodlights", "Goals"], openMinute: 8 * 60, closeMinute: 22 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  },
  {
    name: "Court 2 · basketball", kind: "court", building: "Sports hall", floor: "Indoor hall", capacity: 12,
    features: ["Indoor", "Scoreboard"], openMinute: 8 * 60, closeMinute: 22 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  },
  {
    name: "Court 3 · padel", kind: "court", building: "Sports hall", floor: "Outdoor court", capacity: 4,
    features: ["Floodlights", "Rackets at the desk"], openMinute: 8 * 60, closeMinute: 22 * 60,
    openDays: ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  },
];

export async function seedSpaces() {
  const saved = [];
  for (const space of SPACES) {
    const record = await StudySpace.findOneAndUpdate(
      { name: space.name },
      { $set: { ...space, slotMinutes: 60, isActive: true } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    saved.push(record.name);
  }
  return saved;
}
