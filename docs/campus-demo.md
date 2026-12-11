# Campus demo

Run `npm run demo:campus`, then open http://127.0.0.1:3101/demo-guide.

The launcher creates a fresh disposable MongoDB replica set. It ignores `MONGODB_URI` and never seeds an existing database. Stop with Ctrl+C. Data resets on restart. Use `CAMPUS_DEMO_PORT` to change the port. A MongoDB runtime must be available to mongodb-memory-server; `MONGOMS_SYSTEM_BINARY` can select a local installation.

All accounts use `CampusDemo123!`.

| Account | Demo tutorial room | Mapped building |
| --- | --- | --- |
| map1@student.guc.edu.eg | B1.101 | B1 |
| map2@student.guc.edu.eg | B2.101 | B2 |
| map3@student.guc.edu.eg | B3.101 | B3 |
| map4@student.guc.edu.eg | B4.101 | B4 |
| map5@student.guc.edu.eg | B5.101 | B5 |
| map6@student.guc.edu.eg | C1.101 | C1 |
| map7@student.guc.edu.eg | C2.101 | C2 |
| map8@student.guc.edu.eg | C3.101 | C3 |
| map9@student.guc.edu.eg | C4.101 | C4 |
| map10@student.guc.edu.eg | D1.101 | D1 |

Each student has a processed schedule with a Database I tutorial tomorrow at 10:30 Cairo time. The room assignments are synthetic. Building coordinates come from the bundled campus map; indoor classroom doors and the physical existence of these exact room numbers are not asserted.

Sign in, open Campus map, choose Directions to tutorial, select Gate 1 and Show full route. Try device location or Pick on map, switch 2D/3D, and try a phone-sized window. Sign out between accounts. Directions end at a mapped building entrance or nearby path.

Teaching assistant: `campus.ta@guc.edu.eg`. Open Space reservations to test the ten teaching rooms outside their tutorial times. Coordinator: `campus.coordinator@guc.edu.eg`. This coordinator can create midterm/final polls for the demo course; all ten students are registered for it.

The automated browser suite `tests/browser/campus-demo.spec.mjs` verifies all ten tutorial destinations and routes plus booking search, keyboard selection and mobile layout. `campus-stress.integration.test.js` checks the actual schedule API responses, 10,000 route calculations, and eight waves of ten competing bookings with cancellation/reopening checks.
