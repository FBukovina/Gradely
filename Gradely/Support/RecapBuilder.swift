import Foundation

/// One semester of school data as the device has it.
struct RecapSemester {
    let period: ReportCardPeriod
    let subjects: [Subject]
    let absence: AbsenceResponse?
    /// By subject ID; worked out once per semester, not per recap.
    var prepared: [String: PreparedGradeCalculation] = [:]

    func prepared(_ subject: Subject) -> PreparedGradeCalculation {
        prepared[subject.id] ?? GradeMath.prepare(subject)
    }
}

struct RecapInput {
    var semesters: [RecapSemester] = []
    var reportCards: [ReportCardTerm] = []
    /// Nil until the period's timetable weeks were loaded.
    var timetableWeeks: [TimetableWeek]?
    /// The live semester's missed lessons by date key, for the absence slide.
    var absenceLessons: [String: AbsenceDayLessons]?
    var now: Date
}

/// Turns a period's marks, absence and timetable into a `Recap`. Everything
/// is computed on the device.
enum RecapBuilder {
    static func build(_ period: RecapPeriod, input: RecapInput) -> Recap {
        let calendar = RecapCalendar.calendar
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: input.now)) ?? input.now
        let end = min(period.end, tomorrow)
        let semesters = input.semesters.filter { period.semesters.contains($0.period) }
        let entries = markEntries(in: semesters, from: period.start, to: end)
        let numeric = entries.filter { $0.value != nil }

        var distribution = Array(repeating: 0, count: 5)
        var otherMarks = 0
        for entry in entries {
            if let bucket = entry.bucket { distribution[bucket - 1] += 1 } else { otherMarks += 1 }
        }

        let subjects = subjectStats(numeric, semesters: semesters, from: period.start, to: end)
        let average = mean(subjects.map(\.average))
        // Outside a month a subject needs three marks to rank, so a single
        // lucky 1 in a rarely marked subject doesn't top a whole semester.
        let minimumMarks = period.kind == .month ? 2 : 3
        let ranked = subjects.filter { $0.markCount >= minimumMarks }.sorted {
            $0.average != $1.average ? $0.average < $1.average : $0.markCount > $1.markCount
        }
        let top = ranked.first
        let toughest = ranked.count >= 2 && (ranked.last?.average ?? 0) - (top?.average ?? 0) >= 0.01 ? ranked.last : nil
        let midpoint = Date(timeIntervalSince1970: (period.start.timeIntervalSince1970 + end.timeIntervalSince1970) / 2)
        let isOngoing = period.isOngoing(at: input.now)

        let card = period.kind == .semester ? reportCard(for: period, semesters: semesters, terms: input.reportCards) : nil
        let lookBack = period.kind == .calendarYear ? lastYear(for: period, input: input, end: end) : nil
        let springSemester = ReportCardPeriod(startYear: period.year - 1, semester: 2)
        let absence = absence(for: period, semesters: semesters, lessons: input.absenceLessons, end: end)
        let days = absenceDays(in: semesters, from: period.start, to: end)

        return Recap(
            period: period,
            isOngoing: isOngoing,
            markCount: entries.count,
            distribution: distribution,
            otherMarks: otherMarks,
            average: average,
            comparison: comparison(for: period, input: input),
            topSubject: top,
            topSubjects: Array(ranked.prefix(5)),
            toughestSubject: toughest,
            markWall: entries.compactMap { entry in entry.bucket.map { RecapMarkChip(text: entry.markText, bucket: $0) } },
            trend: trend(numeric, semesters: semesters, from: period.start, to: end),
            bestWeekday: bestWeekday(numeric),
            moments: moments(entries: entries, numeric: numeric, midpoint: midpoint),
            absence: absence,
            schoolDays: absence == nil ? [] : weekdays(from: period.start, to: end),
            absentDays: days,
            school: input.timetableWeeks.flatMap { school($0, from: period.start, to: end, absentLessons: absence?.counts.total ?? 0) },
            timetable: input.timetableWeeks.flatMap { timetable($0, from: period.start, to: end) },
            personality: personality(numeric: numeric, subjects: ranked, average: average, period: period,
                                     midpoint: midpoint, end: end, isOngoing: isOngoing),
            reportCard: card,
            lastYear: lookBack,
            springFromReportCard: period.kind == .calendarYear
                && lookBack != nil
                && !input.semesters.contains { $0.period == springSemester && !$0.subjects.flatMap(\.marks).isEmpty }
        )
    }

    // MARK: - Marks

    struct MarkEntry {
        let id: String
        let date: Date
        let subjectID: String
        let subjectName: String
        let markText: String
        /// Nil for marks that don't count towards the average.
        let value: Double?
        let weight: Double
        /// 1–5 for "1"–"5" with or without ±; nil for points and verbal marks.
        let bucket: Int?
    }

    static func markEntries(in semesters: [RecapSemester], from start: Date, to end: Date) -> [MarkEntry] {
        var seen: Set<String> = []
        var entries: [MarkEntry] = []
        for semester in semesters {
            for subject in semester.subjects {
                let prepared = Dictionary(semester.prepared(subject).marks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                for mark in subject.marks {
                    guard let date = MarkDateFormatter.date(from: mark.markDate), date >= start, date < end,
                          seen.insert(mark.id).inserted else { continue }
                    let text = mark.markText.trimmingCharacters(in: .whitespacesAndNewlines)
                    entries.append(MarkEntry(
                        id: mark.id,
                        date: date,
                        subjectID: subject.id,
                        subjectName: subject.trimmedName,
                        markText: text,
                        value: prepared[mark.id]?.value,
                        weight: prepared[mark.id]?.weight.value ?? 1,
                        bucket: mark.isPoints ? nil : bucket(for: text)
                    ))
                }
            }
        }
        return entries.sorted { $0.date != $1.date ? $0.date < $1.date : $0.id < $1.id }
    }

    static func bucket(for markText: String) -> Int? {
        guard let first = markText.first, let digit = first.wholeNumberValue, (1...5).contains(digit) else { return nil }
        let rest = markText.dropFirst()
        return rest.isEmpty || rest == "+" || rest == "-" ? digit : nil
    }

    /// Weighted per subject; a subject wholly inside the period keeps its
    /// official Bakaláři average, so a semester recap matches the Marks screen.
    private static func subjectStats(_ numeric: [MarkEntry], semesters: [RecapSemester], from start: Date, to end: Date) -> [RecapSubjectStat] {
        let bySubject = Dictionary(grouping: numeric, by: \.subjectID)
        return bySubject.compactMap { subjectID, marks -> RecapSubjectStat? in
            guard let name = marks.last?.subjectName else { return nil }
            var average = weightedMean(marks)
            let sources = semesters.compactMap { semester in
                semester.subjects.first { $0.id == subjectID }.map { semester.prepared($0) }
            }
            if sources.count == 1, let prepared = sources.first {
                let inside = prepared.marks.allSatisfy { mark in mark.date.map { $0 >= start && $0 < end } ?? false }
                if inside, let official = prepared.displayAverage { average = official }
            }
            return average.map { RecapSubjectStat(id: subjectID, name: name, average: $0, markCount: marks.count) }
        }
        .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    static func weightedMean(_ entries: [MarkEntry]) -> Double? {
        let totalWeight = entries.reduce(0) { $0 + $1.weight }
        guard totalWeight > 0 else { return nil }
        let average = entries.reduce(0) { $0 + ($1.value ?? 0) * $1.weight } / totalWeight
        return average.isFinite ? average : nil
    }

    static func mean(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    /// Mean of the subject averages, like `GradeMath.overallAverage`.
    private static func average(in semesters: [RecapSemester], from start: Date, to end: Date) -> Double? {
        let numeric = markEntries(in: semesters, from: start, to: end).filter { $0.value != nil }
        return mean(subjectStats(numeric, semesters: semesters, from: start, to: end).map(\.average))
    }

    private static func comparison(for period: RecapPeriod, input: RecapInput) -> RecapComparison? {
        switch period.kind {
        case .month:
            guard period.number != 9 else { return nil }
            let previous = RecapPeriod.month(period.number == 1 ? 12 : period.number - 1,
                                             of: period.number == 1 ? period.year - 1 : period.year)
            let semesters = input.semesters.filter { previous.semesters.contains($0.period) }
            return average(in: semesters, from: previous.start, to: previous.end)
                .map { RecapComparison(basis: .previousMonth, average: $0) }
        case .quarter, .semester:
            let previous = period.number == 1
                ? ReportCardPeriod(startYear: period.year - 1, semester: 2)
                : ReportCardPeriod(startYear: period.year, semester: 1)
            return input.reportCards.first { $0.matches(previous) }?.average
                .map { RecapComparison(basis: .previousReportCard, average: $0) }
        case .calendarYear:
            return nil
        }
    }

    // MARK: - Trend and weekdays

    /// The average at the end of every week, worked out the same way as the
    /// headline one, so the line ends on it.
    private static func trend(_ numeric: [MarkEntry], semesters: [RecapSemester], from start: Date, to end: Date) -> [RecapTrendPoint] {
        let calendar = RecapCalendar.calendar
        var points: [RecapTrendPoint] = []
        var weekEnd = TimetableDates.addingWeeks(1, to: TimetableDates.monday(of: start))
        while true {
            let cut = min(weekEnd, end)
            let marks = numeric.filter { $0.date < cut }
            if !marks.isEmpty, let average = mean(subjectStats(marks, semesters: semesters, from: start, to: cut).map(\.average)) {
                points.append(RecapTrendPoint(date: calendar.date(byAdding: .day, value: -1, to: cut) ?? cut, average: average))
            }
            if cut >= end { break }
            weekEnd = TimetableDates.addingWeeks(1, to: weekEnd)
        }
        guard points.count >= 3,
              let low = points.map(\.average).min(), let high = points.map(\.average).max(), high - low >= 0.01 else { return [] }
        return points
    }

    /// Needs at least three marks on two different weekdays to compare.
    private static func bestWeekday(_ numeric: [MarkEntry]) -> RecapWeekday? {
        let byDay = Dictionary(grouping: numeric) { RecapCalendar.calendar.component(.weekday, from: $0.date) }
            .filter { (2...6).contains($0.key) && $0.value.count >= 3 }
        guard byDay.count >= 2 else { return nil }
        return byDay.compactMap { day, marks in weightedMean(marks).map { RecapWeekday(weekday: day, average: $0) } }
            .min { $0.average != $1.average ? $0.average < $1.average : $0.weekday < $1.weekday }
    }

    /// Monday to Friday from `start` up to `end`.
    private static func weekdays(from start: Date, to end: Date) -> [Date] {
        let calendar = RecapCalendar.calendar
        var days: [Date] = []
        var day = calendar.startOfDay(for: start)
        while day < end {
            if (2...6).contains(calendar.component(.weekday, from: day)) { days.append(day) }
            day = calendar.date(byAdding: .day, value: 1, to: day) ?? end
        }
        return days
    }

    private static func absenceDays(in semesters: [RecapSemester], from start: Date, to end: Date) -> Set<Date> {
        let calendar = RecapCalendar.calendar
        let days = semesters.compactMap(\.absence).flatMap(\.absences).filter { day in
            AbsenceSummary.totalCounts(for: [day]).total > 0
        }
        return Set(days.compactMap { MarkDateFormatter.date(from: $0.date) }
            .filter { $0 >= start && $0 < end }
            .map { calendar.startOfDay(for: $0) })
    }

    // MARK: - Moments

    private static func moments(entries: [MarkEntry], numeric: [MarkEntry], midpoint: Date) -> [RecapMoment] {
        var moments: [RecapMoment] = []

        var longest = 0, current = 0
        for entry in entries where entry.bucket != nil {
            current = entry.bucket == 1 ? current + 1 : 0
            longest = max(longest, current)
        }
        if longest >= 3 { moments.append(.onesStreak(count: longest)) }

        let comebacks = Dictionary(grouping: numeric, by: \.subjectID).compactMap { _, marks -> (String, Double, Double)? in
            let first = marks.filter { $0.date < midpoint }, second = marks.filter { $0.date >= midpoint }
            guard first.count >= 2, second.count >= 2,
                  let before = weightedMean(first), let after = weightedMean(second), before - after >= 0.3,
                  let name = marks.last?.subjectName else { return nil }
            return (name, before, after)
        }
        if let best = comebacks.max(by: { $0.1 - $0.2 < $1.1 - $1.2 }) {
            moments.append(.comeback(subject: best.0, from: best.1, to: best.2))
        }

        let weights = numeric.map(\.weight)
        if let heaviest = numeric.max(by: { $0.weight != $1.weight ? $0.weight < $1.weight : $0.date > $1.date }),
           let lightest = weights.min(), heaviest.weight > lightest {
            moments.append(.heaviestMark(markText: heaviest.markText, subject: heaviest.subjectName, weight: heaviest.weight))
        }

        let days = Dictionary(grouping: entries) { RecapCalendar.calendar.startOfDay(for: $0.date) }
        if let busiest = days.max(by: { $0.value.count != $1.value.count ? $0.value.count < $1.value.count : $0.key > $1.key }),
           busiest.value.count >= 2 {
            moments.append(.busiestDay(date: busiest.key, count: busiest.value.count))
        }
        return Array(moments.prefix(3))
    }

    // MARK: - Personality

    private static func personality(
        numeric: [MarkEntry], subjects: [RecapSubjectStat], average: Double?, period: RecapPeriod,
        midpoint: Date, end: Date, isOngoing: Bool
    ) -> RecapPersonality? {
        guard period.kind != .month, numeric.count >= 5 else { return nil }
        let values = numeric.compactMap(\.value)
        let ones = numeric.filter { $0.bucket == 1 }.count

        if let average, average <= 1.5, Double(ones) / Double(numeric.count) >= 0.5 { return .straightAs }

        let first = values.enumerated().filter { numeric[$0.offset].date < midpoint }.map(\.element)
        let second = values.enumerated().filter { numeric[$0.offset].date >= midpoint }.map(\.element)
        if first.count >= 3, second.count >= 3, let before = mean(first), let after = mean(second), before - after >= 0.4 {
            return .comeback
        }

        if let mean = mean(values) {
            let variance = values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(values.count)
            if variance.squareRoot() >= 1.0 { return .rollercoaster }
        }

        if !isOngoing {
            let lastStretch = end.addingTimeInterval(-end.timeIntervalSince(period.start) * 0.2)
            if Double(numeric.filter { $0.date >= lastStretch }.count) / Double(numeric.count) >= 0.4 { return .lastMinute }
        }

        if let best = subjects.first, let worst = subjects.last, worst.average - best.average >= 1.5 {
            return .specialty(subject: best.name)
        }
        return .steady
    }

    // MARK: - Absence

    private static func absence(for period: RecapPeriod, semesters: [RecapSemester],
                                lessons: [String: AbsenceDayLessons]?, end: Date) -> RecapAbsence? {
        let responses = semesters.compactMap(\.absence)
        guard !responses.isEmpty else { return nil }
        let days = responses.flatMap(\.absences).filter { day in
            MarkDateFormatter.date(from: day.date).map { $0 >= period.start && $0 < end } ?? false
        }
        let counts = AbsenceSummary.totalCounts(for: days)

        var top: (name: String, hours: Int)?
        if period.kind == .semester, let subjects = responses.first?.absencesPerSubject,
           let most = subjects.max(by: { $0.base < $1.base }), most.base > 0 {
            top = (most.subjectName.trimmingCharacters(in: .whitespacesAndNewlines), most.base)
        } else if let lessons {
            let dateKeys = Set(days.map { AbsenceOverrideProjection.dateKey($0.date) })
            let missed = lessons.filter { dateKeys.contains($0.key) }.values.flatMap(\.lessons).filter { !$0.isHidden }
            let bySubject = Dictionary(missed.map { ($0.subjectName, 1) }, uniquingKeysWith: +)
            if let most = bySubject.max(by: { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }) {
                top = (most.key, most.value)
            }
        }
        return RecapAbsence(counts: counts, topSubject: top?.name, topSubjectHours: top?.hours ?? 0)
    }

    // MARK: - Timetable

    private static func timetable(_ weeks: [TimetableWeek], from start: Date, to end: Date) -> RecapTimetable? {
        var seenDays: Set<String> = []
        var lessons = 0, canceled = 0, substitutions = 0
        var canceledBySubject: [String: Int] = [:]
        var sequence: [(date: Date, hour: Int, kind: RecapTimetable.Lesson)] = []
        for week in weeks {
            for day in week.days where day.dayType == .workDay {
                guard let date = day.date, date >= start, date < end, seenDays.insert(day.id).inserted else { continue }
                for lesson in day.lessons where lesson.subjectName != nil || lesson.changeKind != .none {
                    lessons += 1
                    var kind = RecapTimetable.Lesson.held
                    switch lesson.changeKind {
                    case .canceled:
                        canceled += 1
                        kind = .canceled
                        if let name = lesson.subjectName { canceledBySubject[name, default: 0] += 1 }
                    case .substitution:
                        substitutions += 1
                        kind = .substitution
                    case .none, .roomChanged, .added:
                        break
                    }
                    sequence.append((date, lesson.hour.id, kind))
                }
            }
        }
        guard lessons > 0 else { return nil }
        let top = canceledBySubject.max { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }?.key
        let ordered = sequence.sorted { $0.date != $1.date ? $0.date < $1.date : $0.hour < $1.hour }.map(\.kind)
        return RecapTimetable(lessons: lessons, canceled: canceled, substitutions: substitutions,
                              topCanceledSubject: top, sequence: ordered)
    }

    /// Lessons that took place, minus the ones missed, as hours of school.
    private static func school(_ weeks: [TimetableWeek], from start: Date, to end: Date, absentLessons: Int) -> RecapSchool? {
        let calendar = RecapCalendar.calendar
        var seenDays: Set<String> = []
        var minutes = 0, lessons = 0
        var byTeacher: [String: Int] = [:], bySubject: [String: Int] = [:]
        var longest: (date: Date, count: Int)?
        for week in weeks {
            for day in week.days where day.dayType == .workDay {
                guard let date = day.date, date >= start, date < end, seenDays.insert(day.id).inserted else { continue }
                let held = day.lessons.filter { $0.subjectName != nil && !$0.isCanceled }
                for lesson in held {
                    lessons += 1
                    minutes += lessonMinutes(lesson.hour)
                    if let teacher = lesson.teacherName?.trimmingCharacters(in: .whitespaces), !teacher.isEmpty {
                        byTeacher[teacher, default: 0] += 1
                    }
                    if let subject = lesson.subjectName?.trimmingCharacters(in: .whitespaces), !subject.isEmpty {
                        bySubject[subject, default: 0] += 1
                    }
                }
                if held.count > (longest?.count ?? 0) {
                    longest = (calendar.startOfDay(for: date), held.count)
                }
            }
        }
        guard lessons > 0 else { return nil }
        let missed = min(absentLessons, lessons) * minutes / lessons
        let mostOf: ([String: Int]) -> (String, Int)? = { counts in
            counts.max { $0.value != $1.value ? $0.value < $1.value : $0.key > $1.key }.map { ($0.key, $0.value) }
        }
        let teacher = mostOf(byTeacher), subject = mostOf(bySubject)
        return RecapSchool(
            hours: Int((Double(minutes - missed) / 60).rounded()),
            topTeacher: teacher?.0, topTeacherLessons: teacher?.1 ?? 0,
            longestDay: longest?.date, longestDayLessons: longest?.count ?? 0,
            topSubject: subject?.0, topSubjectLessons: subject?.1 ?? 0
        )
    }

    /// 45 minutes unless the school's bell times say otherwise.
    private static func lessonMinutes(_ hour: TimetableHour) -> Int {
        func minutes(_ time: String) -> Int? {
            let parts = time.split(separator: ":").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
            return parts.count >= 2 ? parts[0] * 60 + parts[1] : nil
        }
        guard let begin = minutes(hour.beginTime), let end = minutes(hour.endTime), end > begin, end - begin <= 120 else { return 45 }
        return end - begin
    }

    // MARK: - Report cards

    private static func reportCard(for period: RecapPeriod, semesters: [RecapSemester], terms: [ReportCardTerm]) -> RecapReportCard? {
        let semester = ReportCardPeriod(startYear: period.year, semester: period.number)
        let term = terms.first { $0.matches(semester) }
        if let term, term.isClosed, !term.marks.isEmpty {
            let values = term.marks.compactMap { GradeMath.parseMarkValue($0.markText) }
            guard let average = term.average ?? mean(values) else { return nil }
            return RecapReportCard(average: average, isEstimate: false,
                                   ones: term.marks.filter { $0.markText == "1" }.count, borderline: 0)
        }
        guard let data = semesters.first(where: { $0.period == semester }), !data.subjects.isEmpty else { return nil }
        let subjects = data.subjects
        let prepared = Dictionary(subjects.map { ($0.id, data.prepared($0)) }, uniquingKeysWith: { first, _ in first })
        let estimates = ReportCardEstimate.estimates(subjects: subjects, prepared: prepared, written: term)
        guard let average = ReportCardEstimate.average(of: estimates) else { return nil }
        return RecapReportCard(average: average, isEstimate: true,
                               ones: estimates.filter { $0.markValue == 1 }.count,
                               borderline: estimates.filter { $0.borderline != nil }.count)
    }

    private static func lastYear(for period: RecapPeriod, input: RecapInput, end: Date) -> RecapLastYear? {
        let spring = ReportCardPeriod(startYear: period.year - 1, semester: 2)
        guard let term = input.reportCards.first(where: { $0.matches(spring) }), term.average != nil || term.absentHours != nil else {
            return nil
        }
        let autumnStart = RecapCalendar.date(period.year, 9, 1)
        let autumn = input.semesters.filter { $0.period == ReportCardPeriod(startYear: period.year, semester: 1) }
        let autumnDays = autumn.compactMap(\.absence).flatMap(\.absences).filter { day in
            MarkDateFormatter.date(from: day.date).map { $0 >= autumnStart && $0 < end } ?? false
        }
        return RecapLastYear(
            springTerm: ReportCardText.term(spring),
            springAverage: term.average,
            springAbsentHours: term.absentHours,
            autumnAverage: average(in: autumn, from: autumnStart, to: end),
            autumnAbsentHours: autumn.contains { $0.absence != nil } ? AbsenceSummary.totalCounts(for: autumnDays).total : nil
        )
    }
}
