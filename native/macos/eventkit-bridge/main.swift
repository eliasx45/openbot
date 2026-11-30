// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): OpenBot's bridge to macOS EventKit (Calendar and
// Reminders, every account the Mac has). OpenBot starts it once and talks JSON lines over stdin/stdout:
//
//   → {"id":1,"cmd":"status"}                       ← {"id":1,"ok":true,"result":{"event":"fullAccess",...}}
//   ← {"event":"changed"}                           (Calendar or Reminders data changed, in any app)
//
// Commands: status, requestAccess {entity}, calendars {entity}, events {from,to,calendarIds},
// saveEvent {event}, removeEvent {id}, reminders {calendarIds}, remindersById {ids}, saveReminder {reminder},
// removeReminder {id}. Times are local wall clock "YYYY-MM-DDTHH:MM".
//
// Safety:
// - Only `requestAccess` can show the macOS prompt; every other command answers "noAccess" without access.
// - An event OpenBot writes carries the URL `openbot://planner/...` (the marker). `saveEvent` changes and
//   `removeEvent` removes only events with a marker, so no event of the user's is ever changed or deleted.
//   `removeReminder` also needs the marker. `saveReminder` may change a user's reminder (completion and, when
//   two-way is on, its title, notes, date and priority), never its list, and never deletes it.
// - There is no command that creates or deletes a calendar. Only `--live-check` does, and only its own test
//   calendar "OpenBot Test (delete me)", which it deletes before it exits.
//
//   OpenBotEventKitBridge                 (the JSON-lines bridge)
//   OpenBotEventKitBridge --status        (prints the access state, never asks)
//   OpenBotEventKitBridge --live-check    (the real-EventKit check; needs access already given, never asks)

import EventKit
import Foundation

let store = EKEventStore()
let output = NSLock()
let marker = "openbot://planner/"
let testCalendarTitle = "OpenBot Test (delete me)"

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
  output.lock()
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  output.unlock()
}

struct BridgeError: Error { let message: String }

func fail(_ message: String) -> BridgeError { BridgeError(message: message) }

// MARK: access

func permission(_ entity: EKEntityType) -> String {
  let status = EKEventStore.authorizationStatus(for: entity)
  if #available(macOS 14.0, *) {
    switch status {
    case .fullAccess: return "fullAccess"
    case .writeOnly: return "writeOnly"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "denied"
    }
  }
  switch status.rawValue {
  case 3: return "fullAccess"  // .authorized before macOS 14
  case 2: return "denied"
  case 1: return "restricted"
  default: return "notDetermined"
  }
}

func entityType(_ name: Any?) throws -> EKEntityType {
  switch name as? String {
  case "event": return .event
  case "reminder": return .reminder
  default: throw fail("Unknown entity.")
  }
}

func need(_ entity: EKEntityType) throws {
  let state = permission(entity)
  if state != "fullAccess" { throw fail("noAccess:\(state)") }
}

func requestAccess(_ entity: EKEntityType) -> String {
  if permission(entity) != "notDetermined" { return permission(entity) }
  let done = DispatchSemaphore(value: 0)
  let finish: (Bool, Error?) -> Void = { _, _ in done.signal() }
  if #available(macOS 14.0, *) {
    if entity == .event { store.requestFullAccessToEvents(completion: finish) }
    else { store.requestFullAccessToReminders(completion: finish) }
  } else {
    store.requestAccess(to: entity, completion: finish)
  }
  done.wait()
  store.refreshSourcesIfNecessary()
  return permission(entity)
}

// MARK: dates

let posix = Locale(identifier: "en_US_POSIX")

func wallFormatter(_ zone: TimeZone = .current) -> DateFormatter {
  let formatter = DateFormatter()
  formatter.locale = posix
  formatter.timeZone = zone
  formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
  return formatter
}

func dayFormatter() -> DateFormatter {
  let formatter = DateFormatter()
  formatter.locale = posix
  formatter.timeZone = .current
  formatter.dateFormat = "yyyy-MM-dd"
  return formatter
}

let iso: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

func wall(_ date: Date) -> String { wallFormatter().string(from: date) }

func parseWall(_ text: Any?, zone: TimeZone = .current) throws -> Date {
  guard let text = text as? String, let date = wallFormatter(zone).date(from: String(text.prefix(16))) else {
    throw fail("Use YYYY-MM-DDTHH:MM.")
  }
  return date
}

func parseDay(_ text: Any?) throws -> Date {
  guard let text = text as? String, let date = dayFormatter().date(from: String(text.prefix(10))) else {
    throw fail("Use YYYY-MM-DD.")
  }
  return date
}

// MARK: calendars

func hex(_ color: CGColor?) -> String {
  guard let color, let rgb = color.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil),
    let parts = rgb.components, parts.count >= 3
  else { return "#8e8e93" }
  let value = { (part: CGFloat) in max(0, min(255, Int((part * 255).rounded()))) }
  return String(format: "#%02x%02x%02x", value(parts[0]), value(parts[1]), value(parts[2]))
}

func calendarJSON(_ calendar: EKCalendar, defaultId: String?) -> [String: Any] {
  [
    "id": calendar.calendarIdentifier,
    "title": calendar.title,
    "color": hex(calendar.cgColor),
    "account": calendar.source?.title ?? "",
    "writable": calendar.allowsContentModifications,
    "isDefault": calendar.calendarIdentifier == defaultId,
  ]
}

func calendars(_ entity: EKEntityType) throws -> [[String: Any]] {
  try need(entity)
  let defaultId =
    entity == .event
    ? store.defaultCalendarForNewEvents?.calendarIdentifier : store.defaultCalendarForNewReminders()?.calendarIdentifier
  return store.calendars(for: entity).map { calendarJSON($0, defaultId: defaultId) }
}

func calendar(_ id: Any?, _ entity: EKEntityType) throws -> EKCalendar {
  guard let id = id as? String, let calendar = store.calendar(withIdentifier: id),
    calendar.allowedEntityTypes.contains(entity == .event ? .event : .reminder)
  else { throw fail("No such calendar.") }
  return calendar
}

// MARK: events

func eventJSON(_ event: EKEvent) -> [String: Any] {
  let id = event.eventIdentifier ?? event.calendarItemIdentifier
  var start = wall(event.startDate)
  var end = wall(event.endDate)
  if event.isAllDay {
    start = String(start.prefix(10)) + "T00:00"
    let last = event.endDate.addingTimeInterval(-1)
    end = String(wall(max(last, event.startDate)).prefix(10)) + "T23:59"
  }
  var json: [String: Any] = [
    "id": id,
    "key": "\(id)|\(wall(event.occurrenceDate ?? event.startDate))",
    "calendarId": event.calendar?.calendarIdentifier ?? "",
    "title": event.title ?? "",
    "start": start,
    "end": end,
    "allDay": event.isAllDay,
    "recurring": event.hasRecurrenceRules,
    "attendees": (event.attendees ?? []).compactMap { participant -> String? in
      if let name = participant.name, !name.isEmpty { return name }
      let url = participant.url.absoluteString
      return url.hasPrefix("mailto:") ? String(url.dropFirst(7)) : url
    },
  ]
  if let notes = event.notes { json["notes"] = notes }
  if let location = event.location { json["location"] = location }
  if let url = event.url { json["url"] = url.absoluteString }
  if let zone = event.timeZone, !event.isAllDay { json["timezone"] = zone.identifier }
  return json
}

func events(_ input: [String: Any]) throws -> [[String: Any]] {
  try need(.event)
  let from = try parseDay(input["from"])
  guard let to = Calendar.current.date(byAdding: .day, value: 1, to: try parseDay(input["to"])) else { throw fail("Bad range.") }
  let ids = Set(input["calendarIds"] as? [String] ?? [])
  let chosen = store.calendars(for: .event).filter { ids.contains($0.calendarIdentifier) }
  if chosen.isEmpty { return [] }
  let predicate = store.predicateForEvents(withStart: from, end: to, calendars: chosen)
  return store.events(matching: predicate).map(eventJSON)
}

func isOurs(_ item: EKCalendarItem) -> Bool { item.url?.absoluteString.hasPrefix(marker) == true }

let weekdays: [EKWeekday] = [.sunday, .monday, .tuesday, .wednesday, .thursday, .friday, .saturday]

func recurrence(_ value: Any?) throws -> [EKRecurrenceRule]? {
  guard let rule = value as? [String: Any] else { return nil }
  let frequency: EKRecurrenceFrequency
  switch rule["every"] as? String {
  case "day": frequency = .daily
  case "week": frequency = .weekly
  case "month": frequency = .monthly
  case "year": frequency = .yearly
  default: throw fail("Unknown repeat.")
  }
  var end: EKRecurrenceEnd?
  if let until = rule["until"] as? String { end = EKRecurrenceEnd(end: try parseDay(until).addingTimeInterval(86_399)) }
  else if let count = rule["count"] as? Int { end = EKRecurrenceEnd(occurrenceCount: count) }
  let days = (rule["weekdays"] as? [Int])?.compactMap { $0 >= 0 && $0 < 7 ? EKRecurrenceDayOfWeek(weekdays[$0]) : nil }
  return [
    EKRecurrenceRule(
      recurrenceWith: frequency, interval: max(1, rule["interval"] as? Int ?? 1),
      daysOfTheWeek: frequency == .weekly ? days : nil, daysOfTheMonth: nil, monthsOfTheYear: nil,
      weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: end)
  ]
}

func saveEvent(_ input: [String: Any]) throws -> [String: Any] {
  try need(.event)
  let event: EKEvent
  if let id = input["id"] as? String {
    guard let existing = store.event(withIdentifier: id) else { throw fail("No such event.") }
    guard isOurs(existing) else { throw fail("This event was not made by OpenBot.") }
    event = existing
  } else {
    event = EKEvent(eventStore: store)
  }
  let target = try calendar(input["calendarId"], .event)
  guard target.allowsContentModifications else { throw fail("This calendar is read-only.") }
  guard let mark = input["url"] as? String, mark.hasPrefix(marker), let url = URL(string: mark) else {
    throw fail("An OpenBot event needs its marker.")
  }
  let allDay = input["allDay"] as? Bool ?? false
  let zone = (input["timezone"] as? String).flatMap { TimeZone(identifier: $0) } ?? .current
  event.calendar = target
  event.title = input["title"] as? String ?? ""
  event.notes = input["notes"] as? String
  event.location = input["location"] as? String
  event.url = url
  event.isAllDay = allDay
  event.timeZone = allDay ? nil : zone
  event.startDate = try parseWall(input["start"], zone: allDay ? .current : zone)
  event.endDate = try parseWall(input["end"], zone: allDay ? .current : zone)
  if event.endDate < event.startDate { event.endDate = event.startDate }
  event.recurrenceRules = try recurrence(input["repeat"])
  try store.save(event, span: .futureEvents, commit: true)
  return eventJSON(event)
}

func removeEvent(_ input: [String: Any]) throws -> [String: Any] {
  try need(.event)
  guard let id = input["id"] as? String else { throw fail("Give an id.") }
  guard let event = store.event(withIdentifier: id) else { return [:] }
  guard isOurs(event) else { throw fail("This event was not made by OpenBot.") }
  try store.remove(event, span: .futureEvents, commit: true)
  return [:]
}

// MARK: reminders

func reminderJSON(_ reminder: EKReminder) -> [String: Any] {
  var json: [String: Any] = [
    "id": reminder.calendarItemIdentifier,
    "calendarId": reminder.calendar?.calendarIdentifier ?? "",
    "title": reminder.title ?? "",
    "completed": reminder.isCompleted,
    "priority": reminder.priority,
  ]
  if let notes = reminder.notes { json["notes"] = notes }
  if let done = reminder.completionDate { json["completedAt"] = iso.string(from: done) }
  if let parts = reminder.dueDateComponents, let year = parts.year, let month = parts.month, let day = parts.day {
    var due: [String: Any] = ["date": String(format: "%04d-%02d-%02d", year, month, day)]
    if let hour = parts.hour, hour != NSDateComponentUndefined {
      due["time"] = String(format: "%02d:%02d", hour, parts.minute ?? 0)
    }
    json["due"] = due
  }
  if let alarm = reminder.alarms?.first(where: { $0.absoluteDate != nil }), let at = alarm.absoluteDate {
    json["alarmAt"] = iso.string(from: at)
  }
  return json
}

func fetch(_ predicate: NSPredicate) -> [EKReminder] {
  let done = DispatchSemaphore(value: 0)
  var found: [EKReminder] = []
  store.fetchReminders(matching: predicate) { reminders in
    found = reminders ?? []
    done.signal()
  }
  done.wait()
  return found
}

func reminders(_ input: [String: Any]) throws -> [[String: Any]] {
  try need(.reminder)
  let ids = Set(input["calendarIds"] as? [String] ?? [])
  let chosen = store.calendars(for: .reminder).filter { ids.contains($0.calendarIdentifier) }
  if chosen.isEmpty { return [] }
  return fetch(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: chosen)).map(reminderJSON)
}

func remindersById(_ input: [String: Any]) throws -> [[String: Any]] {
  try need(.reminder)
  return (input["ids"] as? [String] ?? []).compactMap { store.calendarItem(withIdentifier: $0) as? EKReminder }.map(reminderJSON)
}

func saveReminder(_ input: [String: Any]) throws -> [String: Any] {
  try need(.reminder)
  let reminder: EKReminder
  if let id = input["id"] as? String {
    guard let existing = store.calendarItem(withIdentifier: id) as? EKReminder else { throw fail("No such reminder.") }
    reminder = existing
  } else {
    reminder = EKReminder(eventStore: store)
    let target = try calendar(input["calendarId"], .reminder)
    guard target.allowsContentModifications else { throw fail("This list is read-only.") }
    guard let mark = input["url"] as? String, mark.hasPrefix(marker), let url = URL(string: mark) else {
      throw fail("An OpenBot reminder needs its marker.")
    }
    reminder.calendar = target
    reminder.url = url
  }
  reminder.title = input["title"] as? String ?? reminder.title
  if input.keys.contains("notes") { reminder.notes = input["notes"] as? String }
  reminder.isCompleted = input["completed"] as? Bool ?? reminder.isCompleted
  reminder.priority = max(0, min(9, input["priority"] as? Int ?? reminder.priority))
  if let due = input["due"] as? [String: Any], let day = due["date"] as? String {
    let date = try parseDay(day)
    var parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
    if let time = due["time"] as? String {
      let clock = time.split(separator: ":").compactMap { Int($0) }
      if clock.count == 2 {
        parts.hour = clock[0]
        parts.minute = clock[1]
      }
    }
    parts.timeZone = parts.hour == nil ? nil : .current
    reminder.dueDateComponents = parts
  } else if input.keys.contains("due") {
    reminder.dueDateComponents = nil
  }
  try store.save(reminder, commit: true)
  return reminderJSON(reminder)
}

func removeReminder(_ input: [String: Any]) throws -> [String: Any] {
  try need(.reminder)
  guard let id = input["id"] as? String else { throw fail("Give an id.") }
  guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { return [:] }
  guard isOurs(reminder) else { throw fail("This reminder was not made by OpenBot.") }
  try store.remove(reminder, commit: true)
  return [:]
}

// MARK: bridge

func handle(_ request: [String: Any]) throws -> Any {
  switch request["cmd"] as? String {
  case "status": return ["event": permission(.event), "reminder": permission(.reminder)]
  case "requestAccess": return requestAccess(try entityType(request["entity"]))
  case "calendars": return try calendars(try entityType(request["entity"]))
  case "events": return try events(request)
  case "saveEvent": return try saveEvent(request["event"] as? [String: Any] ?? [:])
  case "removeEvent": return try removeEvent(request)
  case "reminders": return try reminders(request)
  case "remindersById": return try remindersById(request)
  case "saveReminder": return try saveReminder(request["reminder"] as? [String: Any] ?? [:])
  case "removeReminder": return try removeReminder(request)
  default: throw fail("Unknown command.")
  }
}

func serve() -> Never {
  NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: nil) { _ in
    emit(["event": "changed"])
  }
  Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
      guard let data = line.data(using: .utf8),
        let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { continue }
      let id = request["id"] ?? NSNull()
      do {
        emit(["id": id, "ok": true, "result": try handle(request)])
      } catch let error as BridgeError {
        emit(["id": id, "ok": false, "error": error.message])
      } catch {
        emit(["id": id, "ok": false, "error": error.localizedDescription])
      }
    }
    exit(0)
  }
  dispatchMain()
}

// MARK: live check

/// The real-EventKit check (run by hand, after access was given once): reads, then writes only to a new
/// calendar "OpenBot Test (delete me)", and deletes that calendar. It never asks for access.
func liveCheck() -> Never {
  var report: [String: Any] = ["event": permission(.event), "reminder": permission(.reminder)]
  var steps: [String] = []
  func finish(_ code: Int32) -> Never {
    report["steps"] = steps
    emit(report)
    exit(code)
  }
  guard permission(.event) == "fullAccess" else {
    report["needs"] = "Calendar access for the app that runs this check (System Settings › Privacy & Security › Calendars)."
    finish(3)
  }
  let today = Calendar.current.startOfDay(for: Date())
  let from = Calendar.current.date(byAdding: .day, value: -30, to: today)!
  let to = Calendar.current.date(byAdding: .day, value: 91, to: today)!
  let all = store.calendars(for: .event)
  let read = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: all))
  report["calendars"] = all.count
  report["eventsInWindow"] = read.count
  steps.append("read \(all.count) calendars and \(read.count) events from -30 to +90 days")
  if store.calendars(for: .event).contains(where: { $0.title == testCalendarTitle }) {
    report["error"] = "A calendar named \(testCalendarTitle) exists already; delete it in Calendar.app first."
    finish(4)
  }
  guard let source = store.defaultCalendarForNewEvents?.source ?? store.sources.first(where: { $0.sourceType == .local })
  else {
    report["error"] = "No account to make the test calendar in."
    finish(4)
  }
  let test = EKCalendar(for: .event, eventStore: store)
  test.title = testCalendarTitle
  test.source = source
  var code: Int32 = 0
  do {
    try store.saveCalendar(test, commit: true)
    steps.append("made the calendar \(testCalendarTitle) in \(source.title)")
    let start = Calendar.current.date(byAdding: .hour, value: 10, to: today)!
    let made = try saveEvent([
      "calendarId": test.calendarIdentifier, "title": "OpenBot live check", "start": wall(start),
      "end": wall(start.addingTimeInterval(3_600)), "allDay": false, "url": "\(marker)event/live-check",
    ])
    steps.append("wrote an event")
    let moved = try saveEvent([
      "id": made["id"] as Any, "calendarId": test.calendarIdentifier, "title": "OpenBot live check (moved)",
      "start": wall(start.addingTimeInterval(7_200)), "end": wall(start.addingTimeInterval(10_800)), "allDay": false,
      "url": "\(marker)event/live-check",
    ])
    let back = try events(["from": dayFormatter().string(from: today), "to": dayFormatter().string(from: today), "calendarIds": [test.calendarIdentifier]])
    report["readBack"] = back.count == 1 && (back.first?["title"] as? String) == "OpenBot live check (moved)" && (moved["start"] as? String) == back.first?["start"] as? String
    steps.append("moved it and read it back: \(report["readBack"] ?? false)")
    _ = try removeEvent(["id": made["id"] as Any])
    steps.append("removed the event")
  } catch let error as BridgeError {
    report["error"] = error.message
    code = 5
  } catch {
    report["error"] = error.localizedDescription
    code = 5
  }
  do {
    if let made = store.calendar(withIdentifier: test.calendarIdentifier), made.title == testCalendarTitle {
      try store.removeCalendar(made, commit: true)
      steps.append("deleted the calendar \(testCalendarTitle)")
    }
  } catch {
    report["cleanupError"] = error.localizedDescription
    code = 6
  }
  report["testCalendarLeft"] = store.calendars(for: .event).contains(where: { $0.title == testCalendarTitle })
  finish(code)
}

let arguments = CommandLine.arguments
if arguments.contains("--status") {
  emit(["event": permission(.event), "reminder": permission(.reminder)])
  exit(0)
}
if arguments.contains("--live-check") { liveCheck() }
serve()
