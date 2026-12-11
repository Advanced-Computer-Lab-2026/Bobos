import assert from "node:assert/strict";
import test from "node:test";
import "../public/portal-studio/routes.js";

const { normalize, screenPage, siteEntry } = globalThis.BobosPortalRoutes;
const origin = "http://localhost:5173";

test("site and legacy links enter the illustrated Portal", () => {
  assert.equal(siteEntry(new URL("/", origin)).searchParams.get("page"), "login");
  assert.equal(siteEntry(new URL("/", origin), { signedIn: true }).searchParams.get("page"), "overview");
  const previous = siteEntry(new URL("/workspace.html?screen=slot-changes&layout=2&designs=compare#content", origin));
  assert.equal(previous.pathname, "/portal-studio/index.html");
  assert.equal(previous.search, "?preview=live&page=slot-changes");
  assert.equal(previous.hash, "#content");
  assert.equal(siteEntry(new URL("/coordinator/assign-groups", origin)).searchParams.get("page"), "group-assignments");
});

test("embedded workflow transitions resolve to the same page on reload", () => {
  for (const [from, screen] of [["advising", "preferences"], ["preferences", "student-schedules"], ["slot-changes", "my-schedule"]]) {
    const query = new URLSearchParams({ page: from, screen, preview: "live" });
    normalize(query);
    assert.equal(query.get("page"), screenPage(screen));
    assert.equal(query.has("screen"), false);
    const canonical = query.toString();
    normalize(query);
    assert.equal(query.toString(), canonical);
  }
});

test("new illustrated details, service variants, and calendar callbacks retain their intent", () => {
  const course = new URLSearchParams("page=course-detail&course=CSEN+701");
  normalize(course);
  assert.equal(course.toString(), "page=course-detail&course=CSEN+701");
  assert.equal(siteEntry(new URL("/workspace.html?page=copy-offerings", origin)).searchParams.get("page"), "copy-offerings");
  assert.equal(siteEntry(new URL("/?calendar=connected", origin)).search, "?calendar=connected&preview=live&page=calendar-sync&role=normalStudent");
  assert.equal(screenPage("graduation-review", "advisor"), "my-submitted-plans");
  for (const page of ["courses", "terms", "templates"]) {
    const legacy = siteEntry(new URL(`/academic-services.html?screen=${page}`, origin));
    assert.equal(legacy.searchParams.get("page"), page);
  }
  const genericOverview = new URLSearchParams("page=academic-services");
  normalize(genericOverview);
  assert.equal(genericOverview.get("page"), "overview");
  assert.equal(siteEntry(new URL("/workspace.html?screen=records", origin)).searchParams.get("page"), "records");
});

test("advisor bookmarks resolve to the single illustrated page", () => {
  const legacy = [
    "/portal-studio/index.html?page=advisor-assignment&screen=directory",
    "/portal-studio/index.html?page=academic-services&screen=my-advisor",
    "/workspace.html?screen=my-advisor",
    "/academic-services.html?screen=advisor-assignment",
  ];
  for (const path of legacy) {
    const url = siteEntry(new URL(path, origin));
    assert.equal(url.pathname, "/portal-studio/index.html");
    assert.equal(url.searchParams.get("page"), "my-advisor");
    assert.equal(url.searchParams.has("screen"), false);
  }
  const screenOnly = new URLSearchParams("screen=advisor-assignment");
  normalize(screenOnly);
  assert.equal(screenOnly.toString(), "page=my-advisor");
  const nested = new URLSearchParams("page=my-advisor&screen=advisor-assignment");
  normalize(nested);
  assert.equal(nested.toString(), "page=my-advisor");
});


test("campus links enter the current Portal and retain their destination", () => {
  for (const page of ["campus-map", "space-reservations"]) {
    const url = siteEntry(new URL(`/${page}`, origin));
    assert.equal(url.searchParams.get("page"), page);
  }
  const court = siteEntry(new URL("/space-reservations?space=court-1006852334", origin));
  assert.equal(court.searchParams.get("space"), "court-1006852334");
  for (const alias of ["/space-booking", "/?page=space-booking", "/workspace.html?screen=space-booking"]) {
    const url = siteEntry(new URL(alias, origin));
    assert.equal(url.searchParams.get("page"), "space-reservations");
  }
});

test("Ada compatibility links open the assistant over the linked Portal page", () => {
  for (const href of ["/ada", "/ada/", "/portal-studio/index.html?page=ada", "/workspace.html?screen=ada"]) {
    const { searchParams } = siteEntry(new URL(href, origin));
    assert.equal(searchParams.get("page"), "overview");
    assert.equal(searchParams.get("ada"), "1");
  }
  const bookmark = new URLSearchParams("page=ada&from=space-reservations&space=court-1006852334");
  normalize(bookmark);
  assert.equal(bookmark.get("page"), "space-reservations");
  assert.equal(bookmark.get("ada"), "1");
  assert.equal(bookmark.get("space"), "court-1006852334");
  assert.equal(bookmark.has("from"), false);
});
