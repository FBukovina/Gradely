import Foundation

/// Shared timetable clock parsing, including validation before Calendar can normalize bad input.
enum TimetableLessonTiming {
    static func date(_ time: String, on day: Date, calendar: Calendar = .current) -> Date? {
        let parts = time.split(separator: ":")
        guard parts.count == 2, let hour = Int(parts[0]), let minute = Int(parts[1]),
              (0...23).contains(hour), (0...59).contains(minute) else { return nil }
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day)
    }
}

enum MarkDateFormatter {
    private static let lock = NSLock()

    private static let isoFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let fallbackISOFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    private static let fallbackDayFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    private static var parsedDateCache: [String: Date?] = [:]
    private static var relativeFormatters: [String: RelativeDateTimeFormatter] = [:]

    static func date(from string: String) -> Date? {
        lock.lock()
        defer { lock.unlock() }

        if let cached = parsedDateCache[string] {
            return cached
        }
        let parsed: Date?
        if let date = isoFormatter.date(from: string) {
            parsed = date
        } else if let date = fallbackISOFormatter.date(from: string) {
            parsed = date
        } else {
            let value = String(string.split(separator: "T").first ?? "")
            parsed = fallbackDayFormatter.date(from: value)
        }
        if parsedDateCache.count >= 2048 {
            parsedDateCache.removeAll(keepingCapacity: true)
        }
        parsedDateCache[string] = parsed
        return parsed
    }

    static func shortDate(_ string: String) -> String {
        guard let date = date(from: string) else {
            return String(string.split(separator: "T").first ?? "")
        }
        return SchoolDateFormatting.shortDate(date)
    }

    static func relativeDate(_ string: String, relativeTo now: Date = Date()) -> String {
        guard let date = date(from: string) else { return "" }
        let locale = AppLanguageOverride.locale
        lock.lock()
        defer { lock.unlock() }
        let formatter: RelativeDateTimeFormatter
        if let existing = relativeFormatters[locale.identifier] {
            formatter = existing
        } else {
            let created = RelativeDateTimeFormatter()
            created.locale = locale
            created.unitsStyle = .full
            relativeFormatters[locale.identifier] = created
            formatter = created
        }
        return formatter.localizedString(for: date, relativeTo: now)
    }
}

/// Week math for the timetable: Monday-anchored navigation and the API `date` parameter.
enum TimetableDates {
    /// Gregorian calendar pinned to Monday-first so week boundaries match the Czech school week
    /// regardless of the device locale.
    nonisolated static let weekCalendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.firstWeekday = 2 // Monday
        return calendar
    }()

    nonisolated private static let apiFormatterLock = NSLock()
    nonisolated private static let apiFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    /// Monday of the week containing `date`.
    static func monday(of date: Date) -> Date {
        let components = weekCalendar.dateComponents([.yearForWeekOfYear, .weekOfYear], from: date)
        return weekCalendar.date(from: components) ?? date
    }

    /// Shifts `date` by whole weeks (negative goes back).
    static func addingWeeks(_ count: Int, to date: Date) -> Date {
        weekCalendar.date(byAdding: .weekOfYear, value: count, to: date) ?? date
    }

    /// `yyyy-MM-dd` string for the timetable `date` query parameter.
    nonisolated static func apiDateString(_ date: Date) -> String {
        apiFormatterLock.lock()
        defer { apiFormatterLock.unlock() }
        return apiFormatter.string(from: date)
    }

    /// Monday–Friday range in the app's short date style, e.g. "12. 10. – 16. 10.".
    static func weekRangeTitle(weekStart monday: Date) -> String {
        let friday = weekCalendar.date(byAdding: .day, value: 4, to: monday) ?? monday
        guard monday < friday else {
            return SchoolDateFormatting.shortDate(monday)
        }
        return SchoolDateFormatting.shortDate(monday) + " – " + SchoolDateFormatting.shortDate(friday)
    }

    static func weekdayAbbreviation(
        _ date: Date,
        locale: Locale = AppLanguageOverride.locale
    ) -> String {
        date.formatted(Date.FormatStyle(locale: locale).weekday(.abbreviated))
    }

    static func dayNumber(
        _ date: Date,
        locale: Locale = AppLanguageOverride.locale
    ) -> String {
        date.formatted(Date.FormatStyle(locale: locale).day())
    }

    /// API `DayOfWeek` is 1 = Monday … 7 = Sunday; `shortWeekdaySymbols[0]` is Sunday.
    static func weekdayAbbreviation(
        dayOfWeek: Int,
        locale: Locale = AppLanguageOverride.locale
    ) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        let symbols = calendar.shortWeekdaySymbols
        let index = dayOfWeek % 7
        return symbols.indices.contains(index) ? symbols[index] : ""
    }
}
