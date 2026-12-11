import os
import SwiftUI

// MARK: - Palette

/// Gradey Recap's colours. Light and saturated, so the dark ink text keeps at
/// least 4.5 : 1 on every one and on every blend of them, in light and dark
/// mode alike.
enum RecapPalette {
    static let ink = Brand.standardOnAccent
    /// Gradey's own bright teal and green, whatever the season.
    static let mint = Color(.sRGB, red: 0.102, green: 1.0, blue: 0.745)
    static let spring = Color(.sRGB, red: 0.122, green: 0.976, blue: 0.549)
    static let emerald = Color(.sRGB, red: 0.239, green: 0.863, blue: 0.592)
    static let teal = Color(.sRGB, red: 0.235, green: 0.812, blue: 0.812)
    static let sky = Color(.sRGB, red: 0.486, green: 0.784, blue: 1.0)
    static let lime = Color(.sRGB, red: 0.776, green: 0.953, blue: 0.420)
    static let amber = Color(.sRGB, red: 1.0, green: 0.757, blue: 0.271)
    static let rose = Color(.sRGB, red: 1.0, green: 0.561, blue: 0.639)
    static let lilac = Color(.sRGB, red: 0.725, green: 0.651, blue: 1.0)

    /// A recap's own colour: its tile in the list and the accent of its
    /// first slide. Gradey Club members get the Club colours instead.
    static func tile(for period: RecapPeriod) -> Color {
        if GradeyClubStore.shared.isMember {
            return clubTile(for: period)
        }
        return switch period.kind {
        case .month: [teal, lime, rose, amber, lilac][period.number % 5]
        case .quarter: emerald
        case .semester: lilac
        case .calendarYear: amber
        }
    }

    /// The Club palette, led by the member's own accent when they picked one.
    static func clubTile(for period: RecapPeriod) -> Color {
        let own = GradeyClubStore.shared.activeAccent ?? .gold
        let others = ClubTheme.allCases.filter { $0 != own }
        switch period.kind {
        case .month: return ([own] + others)[period.number % ClubTheme.allCases.count].recapTile
        case .quarter, .calendarYear: return own.recapTile
        case .semester: return (others.first ?? own).recapTile
        }
    }

    /// The first and the last slide are Gradey's teal with the recap's own
    /// colour; every slide between has a blend of its own.
    static func gradient(for slide: RecapSlide, in recap: Recap) -> RecapGradient {
        switch slide {
        case .intro: RecapGradient(mint, tile(for: recap.period), spring)
        case .summary: RecapGradient(spring, sky, tile(for: recap.period))
        case .marks: RecapGradient(sky, lilac, teal)
        case .average: RecapGradient(band(GradeMath.band(for: recap.average)), teal, mint)
        case .topSubject: RecapGradient(lilac, rose, amber)
        case .toughestSubject: RecapGradient(amber, rose, lime)
        case .moments: RecapGradient(teal, lime, sky)
        case .absence: RecapGradient(rose, amber, lilac)
        case .school: RecapGradient(sky, mint, lime)
        case .timetable: RecapGradient(lime, teal, amber)
        case .personality: RecapGradient(lilac, sky, rose)
        case .reportCard: RecapGradient(spring, lime, teal)
        case .lastYear: RecapGradient(sky, lilac, mint)
        }
    }

    static func band(_ band: GradeBand) -> Color {
        switch band {
        case .excellent: lime
        case .good, .neutral: teal
        case .average: amber
        case .poor: rose
        }
    }
}

// MARK: - Text

enum RecapText {
    private static var isChronicallyOnline: Bool { AppLanguageOverride.state.withLock { $0 }.isChronicallyOnline }

    /// For keys built at runtime: an interpolated literal would look up
    /// "recap.intro.quarter.%lld" instead of "recap.intro.quarter.1".
    static func localized(_ key: String) -> String {
        AppL10n.string(String.LocalizationValue(key))
    }

    /// "Říjen 2026", "1. čtvrtletí 2026/27", "1. pololetí 2026/27", "Rok 2026".
    static func title(_ period: RecapPeriod) -> String {
        switch period.kind {
        case .month:
            let title = period.start.formatted(Date.FormatStyle(locale: AppLanguageOverride.locale, timeZone: Homework.timeZone).month(.wide).year())
            return isChronicallyOnline ? title.lowercased() : title.prefix(1).uppercased() + title.dropFirst()
        case .quarter:
            return String(format: RecapText.localized("recap.period.quarter.\(period.number)"), schoolYear(period.year))
        case .semester:
            return ReportCardText.term(ReportCardPeriod(startYear: period.year, semester: period.number))
        case .calendarYear:
            return String(format: AppL10n.string("recap.period.year"), String(period.year))
        }
    }

    /// "Říjen", "1. čtvrtletí", "1. pololetí", "Rok 2026": the title without
    /// its school year, for the list that's grouped by it.
    static func shortTitle(_ period: RecapPeriod) -> String {
        switch period.kind {
        case .month:
            let month = period.start.formatted(Date.FormatStyle(locale: AppLanguageOverride.locale, timeZone: Homework.timeZone).month(.wide))
            return isChronicallyOnline ? month.lowercased() : month.prefix(1).uppercased() + month.dropFirst()
        case .quarter, .semester:
            let short = title(period)
                .replacingOccurrences(of: schoolYear(period.year), with: "")
                .trimmingCharacters(in: .whitespaces)
            return keepingOrdinal(short)
        case .calendarYear:
            return title(period)
        }
    }

    /// "Tvůj říjen", "Tvoje 1. čtvrtletí", "Tvůj rok 2026".
    static func headline(_ period: RecapPeriod) -> String {
        switch period.kind {
        case .month:
            let month = period.start.formatted(Date.FormatStyle(locale: AppLanguageOverride.locale, timeZone: Homework.timeZone).month(.wide))
            return String(format: AppL10n.string("recap.intro.month"), month)
        case .quarter:
            return keepingOrdinal(RecapText.localized("recap.intro.quarter.\(period.number)"))
        case .semester:
            return keepingOrdinal(RecapText.localized("recap.intro.semester.\(period.number)"))
        case .calendarYear:
            return String(format: AppL10n.string("recap.intro.year"), String(period.year))
        }
    }

    /// "1. pololetí" never breaks after the "1.".
    private static func keepingOrdinal(_ text: String) -> String {
        text.replacingOccurrences(of: ". ", with: ".\u{00A0}")
    }

    static func schoolYear(_ startYear: Int) -> String {
        ReportCardPeriod(startYear: startYear, semester: 1).schoolYear
    }

    /// "3 známky": picks the plural form by the app's language. With
    /// `localizedStringWithFormat` a Czech app on an English phone would
    /// follow English rules and say "3 známek".
    static func plural(_ key: String, _ count: Int) -> String {
        let format = Bundle.main.localizedString(forKey: key, value: nil, table: nil)
        return String(format: format, locale: AppLanguageOverride.locale, count)
    }

    /// The word under a big number: "známek" for 47. Plural strings must
    /// contain the number, so it's formatted and then taken out again.
    static func noun(_ key: String, count: Int) -> String {
        let text = plural(key, count)
        guard let range = text.range(of: String(count)) else { return text }
        return text.replacingCharacters(in: range, with: "").trimmingCharacters(in: .whitespaces)
    }

    /// "23 známek".
    static func marks(_ count: Int) -> String {
        plural("recap.marksCount", count)
    }

    /// "23 známek · průměr 1,62", for list rows.
    static func summary(_ recap: Recap) -> String {
        var parts: [String] = []
        if recap.markCount > 0 { parts.append(marks(recap.markCount)) }
        if let average = recap.average {
            parts.append(String(format: AppL10n.string("recap.row.average"), GradeMath.formattedAverage(average)))
        }
        if recap.markCount == 0, let absence = recap.absence {
            parts.append(hours(absence.counts.total))
        }
        if recap.isOngoing { parts.append(AppL10n.string("recap.ongoing")) }
        return parts.joined(separator: " · ")
    }

    /// "22 h".
    static func hours(_ value: Int) -> String {
        String(format: AppL10n.string("recap.hours"), value.formatted())
    }

    static func personalityTitle(_ personality: RecapPersonality) -> String {
        switch personality {
        case .specialty(let subject): String(format: AppL10n.string("recap.personality.specialty.title"), subject)
        default: localized("recap.personality.\(personalityKey(personality)).title")
        }
    }

    static func personalityDetail(_ personality: RecapPersonality) -> String {
        localized("recap.personality.\(personalityKey(personality)).detail")
    }

    static func personalityIcon(_ personality: RecapPersonality) -> String {
        switch personality {
        case .straightAs: "crown"
        case .comeback: "rocket-01"
        case .rollercoaster: "roller-coaster"
        case .lastMinute: "clock-01"
        case .specialty: "target-02"
        case .steady: "mountain"
        }
    }

    private static func personalityKey(_ personality: RecapPersonality) -> String {
        switch personality {
        case .straightAs: "straightAs"
        case .comeback: "comeback"
        case .rollercoaster: "rollercoaster"
        case .lastMinute: "lastMinute"
        case .specialty: "specialty"
        case .steady: "steady"
        }
    }

    /// "Nejlíp ti to šlo ve středu": one key per weekday, because Czech
    /// changes the preposition and the ending.
    static func bestWeekday(_ day: RecapWeekday) -> String {
        localized("recap.marks.bestWeekday.\(day.weekday)")
    }

    /// "Jan Novák · 24 hodin".
    static func lessons(_ name: String, _ count: Int) -> String {
        name + " · " + plural("recap.school.lessons", count)
    }

    static func bandLine(_ average: Double) -> String {
        switch GradeMath.band(for: average) {
        case .excellent: AppL10n.string("recap.average.band.excellent")
        case .good, .neutral: AppL10n.string("recap.average.band.good")
        case .average: AppL10n.string("recap.average.band.average")
        case .poor: AppL10n.string("recap.average.band.poor")
        }
    }

    /// "Minulý měsíc 1,74 · o 0,12 líp".
    static func comparison(_ comparison: RecapComparison, average: Double) -> String {
        let basis = comparison.basis == .previousMonth ? "recap.average.previousMonth" : "recap.average.previousReportCard"
        var line = String(format: RecapText.localized(basis), GradeMath.formattedAverage(comparison.average))
        let difference = comparison.average - average
        if abs(difference) >= 0.005 {
            let key = difference > 0 ? "recap.average.delta.better" : "recap.average.delta.worse"
            line += " · " + String(format: RecapText.localized(key), GradeMath.formattedAverage(abs(difference)))
        }
        return line
    }
}

// MARK: - Slide content

/// One slide's content, without the story chrome. The story, the share image
/// and the video all draw it; how far its entrance has got comes from
/// `\.recapSlideTime`.
struct RecapSlideView: View {
    let recap: Recap
    let slide: RecapSlide

    private let ink = RecapPalette.ink

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(ink)
        .accessibilityElement(children: .combine)
    }

    private var tint: Color { RecapPalette.gradient(for: slide, in: recap).lead }

    @ViewBuilder
    private var content: some View {
        switch slide {
        case .intro: intro
        case .marks: marks
        case .average: average
        case .topSubject: topSubjects
        case .toughestSubject: toughest
        case .moments: moments
        case .absence: absence
        case .school: school
        case .timetable: timetable
        case .personality: personality
        case .reportCard: reportCard
        case .lastYear: lastYear
        case .summary: summary
        }
    }

    // MARK: Slides

    private var intro: some View {
        Group {
            RecapLogo(size: 30, showsGradey: true)
                .accessibilityAddTraits(.isHeader)
                .recapReveal(0)
            Spacer(minLength: Spacing.lg)
            Text(verbatim: RecapText.headline(recap.period))
                .font(.gradely(size: 54, weight: .bold, relativeTo: .largeTitle))
                .lineLimit(3)
                .minimumScaleFactor(0.5)
                .recapReveal(0.2, distance: 48)
            Text(verbatim: RecapText.title(recap.period))
                .font(.gradely(.title2).weight(.semibold))
                .opacity(0.75)
                .recapReveal(0.45)
            if recap.isOngoing {
                note(AppL10n.string("recap.intro.ongoing")).recapReveal(0.6)
            }
            if recap.springFromReportCard {
                note(AppL10n.string("recap.intro.springFromReportCard")).recapReveal(0.6)
            }
            RecapMarquee(text: RecapText.shortTitle(recap.period) + "   ·   Gradey Recap", tint: tint)
                .recapReveal(0.8, distance: 0)
            Spacer(minLength: Spacing.lg)
        }
    }

    private var marks: some View {
        Group {
            kicker("recap.marks.kicker").recapReveal(0)
            HStack(alignment: .lastTextBaseline, spacing: Spacing.md) {
                RecapNumber(value: Double(recap.markCount), size: 96) { ($0.isFinite ? Int($0) : 0).formatted() }
                Text(verbatim: RecapText.noun("recap.marks.noun", count: recap.markCount))
                    .font(.gradely(.title2).weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
            }
            .recapReveal(0.1)
            RecapMarkWall(chips: recap.markWall, delay: 0.5)
                .frame(maxWidth: .infinity, minHeight: 80, maxHeight: .infinity)
            gradeCounts.recapReveal(1.8)
            if let day = recap.bestWeekday {
                note(RecapText.bestWeekday(day)).recapReveal(2.1)
            }
        }
    }

    /// 1 to 5 with how many of each, under the wall.
    private var gradeCounts: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            HStack(spacing: 0) {
                ForEach(Array(recap.distribution.enumerated()), id: \.offset) { offset, count in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: count.formatted())
                            .font(.gradely(.title2).weight(.bold).monospacedDigit())
                        Text(verbatim: String(offset + 1))
                            .font(.gradely(.subheadline).weight(.semibold))
                            .opacity(0.7)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
            if recap.otherMarks > 0 {
                Text(verbatim: String(format: AppL10n.string("recap.marks.other"), recap.otherMarks.formatted()))
                    .font(.gradely(.subheadline).weight(.semibold))
                    .opacity(0.7)
            }
        }
    }

    private var average: some View {
        Group {
            kicker("recap.average.kicker").recapReveal(0)
            if let average = recap.average {
                RecapNumber(value: average, from: 5) { GradeMath.formattedAverage($0) }
                    .recapReveal(0.1)
                Text(verbatim: RecapText.bandLine(average))
                    .font(.gradely(.title2).weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .recapReveal(0.5)
                if let comparison = recap.comparison {
                    note(RecapText.comparison(comparison, average: average)).recapReveal(0.7)
                }
            }
            if recap.trend.isEmpty {
                Spacer(minLength: Spacing.lg)
            } else {
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text(verbatim: AppL10n.string("recap.average.trend"))
                        .font(.gradely(.subheadline).weight(.semibold))
                        .opacity(0.7)
                    RecapTrendChart(points: recap.trend, delay: 1.0)
                        .frame(maxWidth: .infinity, minHeight: 90, maxHeight: 220)
                }
                .recapReveal(0.85, distance: 0)
                .frame(maxHeight: .infinity, alignment: .bottom)
            }
        }
    }

    @ViewBuilder
    private var topSubjects: some View {
        let subjects = recap.topSubjects.isEmpty ? Array(recap.topSubject.map { [$0] } ?? []) : recap.topSubjects
        kicker(subjects.count > 1 ? "recap.top5.kicker" : "recap.top.kicker").recapReveal(0)
        Spacer(minLength: Spacing.sm)
        if let first = subjects.first {
            HStack(alignment: .firstTextBaseline, spacing: Spacing.md) {
                Text(verbatim: "1")
                    .font(.gradely(size: 64, weight: .bold, relativeTo: .largeTitle).monospacedDigit())
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text(verbatim: first.name)
                        .font(.gradely(size: 40, weight: .bold, relativeTo: .largeTitle))
                        .lineLimit(2)
                        .minimumScaleFactor(0.5)
                    Text(verbatim: String(format: AppL10n.string("recap.subject.detail"), GradeMath.formattedAverage(first.average), RecapText.marks(first.markCount)))
                        .font(.gradely(.headline))
                        .opacity(0.8)
                }
            }
            .recapReveal(0.25, distance: 40)
        }
        VStack(alignment: .leading, spacing: Spacing.sm) {
            ForEach(Array(subjects.dropFirst().enumerated()), id: \.element.id) { offset, subject in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.md) {
                    Text(verbatim: String(offset + 2))
                        .font(.gradely(.title2).weight(.bold).monospacedDigit())
                        .frame(minWidth: 26, alignment: .leading)
                    Text(verbatim: subject.name)
                        .font(.gradely(.title3).weight(.bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .layoutPriority(1)
                    Spacer(minLength: Spacing.sm)
                    Text(verbatim: GradeMath.formattedAverage(subject.average))
                        .font(.gradely(.title3).weight(.semibold).monospacedDigit())
                        .opacity(0.8)
                }
                .recapReveal(0.6 + Double(offset) * 0.18)
            }
        }
        // Keep every row at its full size: on the shorter 9:16 video canvas
        // the names would otherwise shrink one by one to make room.
        .fixedSize(horizontal: false, vertical: true)
        if let first = subjects.first {
            RecapMarquee(text: first.name, tint: tint)
                .recapReveal(1.4, distance: 0)
        }
        Spacer(minLength: 0)
    }

    private var toughest: some View {
        Group {
            kicker("recap.toughest.kicker").recapReveal(0)
            Spacer(minLength: Spacing.lg)
            if let stat = recap.toughestSubject {
                Text(verbatim: stat.name)
                    .font(.gradely(size: 52, weight: .bold, relativeTo: .largeTitle))
                    .lineLimit(3)
                    .minimumScaleFactor(0.5)
                    .recapReveal(0.2, distance: 48)
                Text(verbatim: String(format: AppL10n.string("recap.subject.detail"), GradeMath.formattedAverage(stat.average), RecapText.marks(stat.markCount)))
                    .font(.gradely(.title3).weight(.semibold))
                    .opacity(0.8)
                    .recapReveal(0.45)
            }
            note(AppL10n.string("recap.toughest.note")).recapReveal(0.7)
            Spacer(minLength: Spacing.lg)
        }
    }

    private var moments: some View {
        Group {
            kicker("recap.moments.kicker").recapReveal(0)
            Spacer(minLength: Spacing.md)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(recap.moments.enumerated()), id: \.offset) { offset, moment in
                    VStack(alignment: .leading, spacing: 0) {
                        if offset > 0 { Rectangle().fill(ink.opacity(0.18)).frame(height: 1) }
                        momentRow(moment)
                            .padding(.vertical, Spacing.lg)
                    }
                    .recapReveal(0.25 + Double(offset) * 0.35)
                }
            }
            Spacer(minLength: Spacing.md)
        }
    }

    private func momentRow(_ moment: RecapMoment) -> some View {
        let title: String, value: String
        switch moment {
        case .onesStreak(let count):
            title = AppL10n.string("recap.moment.streak.title")
            value = RecapText.plural("recap.moment.streak.value", count)
        case .comeback(let subject, let from, let to):
            title = AppL10n.string("recap.moment.comeback.title")
            value = "\(subject) · \(GradeMath.formattedAverage(from)) → \(GradeMath.formattedAverage(to))"
        case .heaviestMark(let markText, let subject, let weight):
            title = AppL10n.string("recap.moment.heaviest.title")
            value = "\(markText) · \(subject) · " + String(format: AppL10n.string("recap.moment.heaviest.weight"), GradeMath.formattedWeight(weight))
        case .busiestDay(let date, let count):
            title = AppL10n.string("recap.moment.busiest.title")
            value = SchoolDateFormatting.weekdayShortDate(date) + " · " + RecapText.marks(count)
        }
        return factRow(title: title, value: value)
    }

    @ViewBuilder
    private var absence: some View {
        kicker("recap.absence.kicker").recapReveal(0)
        if let absence = recap.absence {
            let counts = absence.counts
            HStack(alignment: .lastTextBaseline, spacing: Spacing.md) {
                RecapNumber(value: Double(counts.total), size: 96) { ($0.isFinite ? Int($0) : 0).formatted() }
                if counts.total > 0 {
                    Text(verbatim: RecapText.noun("recap.absence.noun", count: counts.total))
                        .font(.gradely(.title2).weight(.semibold))
                        .lineLimit(2)
                        .minimumScaleFactor(0.7)
                }
            }
            .recapReveal(0.1)
            if counts.total == 0 {
                Text(verbatim: AppL10n.string("recap.absence.zero.title"))
                    .font(.gradely(.title2).weight(.semibold))
                    .recapReveal(0.4)
                note(AppL10n.string("recap.absence.zero.detail")).recapReveal(0.55)
            } else {
                let parts = [
                    (AppL10n.string("absence.category.short.ok"), counts.ok),
                    (AppL10n.string("absence.category.short.unsolved"), counts.unsolved),
                    (AppL10n.string("absence.category.short.missed"), counts.missed),
                    (AppL10n.string("absence.category.short.late"), counts.late)
                ].filter { $0.1 > 0 }.map { "\($0.0) \($0.1)" }
                if !parts.isEmpty { note(parts.joined(separator: " · ")).recapReveal(0.4) }
                if let subject = absence.topSubject {
                    note(String(format: AppL10n.string("recap.absence.topSubject"), subject, RecapText.hours(absence.topSubjectHours)))
                        .recapReveal(0.55)
                }
            }
            if recap.schoolDays.isEmpty {
                Spacer(minLength: Spacing.lg)
            } else {
                RecapDayDots(days: recap.schoolDays, absent: recap.absentDays, delay: 0.7)
                    .frame(maxWidth: .infinity, minHeight: 60, maxHeight: .infinity)
            }
        }
    }

    @ViewBuilder
    private var school: some View {
        kicker("recap.school.kicker").recapReveal(0)
        if let school = recap.school {
            Spacer(minLength: Spacing.sm)
            RecapNumber(value: Double(school.hours)) { Int($0).formatted() }
                .recapReveal(0.1)
            Text(verbatim: RecapText.noun("recap.school.noun", count: school.hours))
                .font(.gradely(.title2).weight(.semibold))
                .padding(.top, -Spacing.md)
                .recapReveal(0.3)
            RecapMarquee(text: RecapText.hours(school.hours) + "   ·   " + RecapText.noun("recap.school.noun", count: school.hours), tint: tint, angle: 4)
                .recapReveal(0.6, distance: 0)
            VStack(alignment: .leading, spacing: Spacing.md) {
                if let teacher = school.topTeacher {
                    factRow(title: AppL10n.string("recap.school.teacher"), value: RecapText.lessons(teacher, school.topTeacherLessons))
                        .recapReveal(0.9)
                }
                if let subject = school.topSubject {
                    factRow(title: AppL10n.string("recap.school.subject"), value: RecapText.lessons(subject, school.topSubjectLessons))
                        .recapReveal(1.1)
                }
                if let day = school.longestDay {
                    factRow(title: AppL10n.string("recap.school.longestDay"),
                            value: RecapText.lessons(SchoolDateFormatting.weekdayShortDate(day), school.longestDayLessons))
                        .recapReveal(1.3)
                }
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var timetable: some View {
        kicker("recap.timetable.kicker").recapReveal(0)
        if let timetable = recap.timetable {
            HStack(alignment: .lastTextBaseline, spacing: Spacing.md) {
                RecapNumber(value: Double(timetable.canceled), size: 96) { ($0.isFinite ? Int($0) : 0).formatted() }
                Text(verbatim: timetable.canceled == 0
                     ? AppL10n.string("recap.timetable.zero")
                     : RecapText.noun("recap.timetable.canceledNoun", count: timetable.canceled))
                    .font(.gradely(.title2).weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
            }
            .recapReveal(0.1)
            RecapLessonGrid(lessons: timetable.sequence, delay: 0.5)
                .frame(maxWidth: .infinity, minHeight: 80, maxHeight: .infinity)
            note(String(format: AppL10n.string("recap.timetable.substitutions"), timetable.substitutions.formatted())
                 + " · " + String(format: AppL10n.string("recap.timetable.lessons"), timetable.lessons.formatted()))
                .recapReveal(1.6)
            if let subject = timetable.topCanceledSubject {
                note(String(format: AppL10n.string("recap.timetable.topCanceled"), subject)).recapReveal(1.8)
            }
        }
    }

    @ViewBuilder
    private var personality: some View {
        kicker("recap.personality.kicker").recapReveal(0)
        if let personality = recap.personality {
            Spacer(minLength: Spacing.lg)
            GradelyIcon(RecapText.personalityIcon(personality), size: 64)
                .dynamicTypeSize(.large)
                .recapReveal(0.15)
            Text(verbatim: RecapText.personalityTitle(personality))
                .font(.gradely(size: 48, weight: .bold, relativeTo: .largeTitle))
                .lineLimit(3)
                .minimumScaleFactor(0.5)
                .recapReveal(0.35, distance: 48)
            Text(verbatim: RecapText.personalityDetail(personality))
                .font(.gradely(.title3).weight(.semibold))
                .opacity(0.8)
                .fixedSize(horizontal: false, vertical: true)
                .recapReveal(0.6)
            RecapMarquee(text: RecapText.personalityTitle(personality), tint: tint)
                .recapReveal(0.9, distance: 0)
            Spacer(minLength: Spacing.lg)
        }
    }

    @ViewBuilder
    private var reportCard: some View {
        kicker("reportCard.title").recapReveal(0)
        if let card = recap.reportCard {
            Spacer(minLength: Spacing.lg)
            RecapNumber(value: card.average, from: 5) { GradeMath.formattedAverage($0) }
                .recapReveal(0.1)
            Text(verbatim: RecapText.localized(card.isEstimate ? "recap.reportCard.estimate" : "recap.reportCard.final"))
                .font(.gradely(.title2).weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .recapReveal(0.4)
            let detail = reportCardDetail(card)
            if !detail.isEmpty { note(detail).recapReveal(0.6) }
            Spacer(minLength: Spacing.lg)
        }
    }

    @ViewBuilder
    private var lastYear: some View {
        kicker("recap.lastYear.kicker").recapReveal(0)
        if let lastYear = recap.lastYear {
            Spacer(minLength: Spacing.lg)
            comparisonBlock(title: lastYear.springTerm, average: lastYear.springAverage,
                            hours: lastYear.springAbsentHours.flatMap { $0.isFinite ? Int($0.rounded()) : nil })
                .recapReveal(0.2)
            Rectangle().fill(ink.opacity(0.18)).frame(height: 1)
                .recapReveal(0.4)
            comparisonBlock(title: AppL10n.string("recap.lastYear.now"), average: lastYear.autumnAverage, hours: lastYear.autumnAbsentHours)
                .recapReveal(0.6)
            Spacer(minLength: Spacing.lg)
        }
    }

    private func reportCardDetail(_ card: RecapReportCard) -> String {
        var parts: [String] = []
        if card.ones > 0 { parts.append(RecapText.plural("recap.reportCard.ones", card.ones)) }
        if card.borderline > 0 { parts.append(RecapText.plural("reportCard.borderlineCount", card.borderline)) }
        return parts.joined(separator: " · ")
    }

    private func comparisonBlock(title: String, average: Double?, hours: Int?) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(verbatim: title)
                .font(.gradely(.subheadline).weight(.semibold))
                .opacity(0.7)
            Text(verbatim: average.map { GradeMath.formattedAverage($0) } ?? "–")
                .font(.gradely(size: 56, weight: .bold, relativeTo: .largeTitle).monospacedDigit())
            if let hours {
                Text(verbatim: String(format: AppL10n.string("recap.lastYear.absence"), RecapText.hours(hours)))
                    .font(.gradely(.title3).weight(.semibold))
                    .opacity(0.8)
            }
        }
    }

    private var summary: some View {
        Group {
            RecapLogo(size: 22, showsGradey: true)
                .accessibilityAddTraits(.isHeader)
                .recapReveal(0)
            Text(verbatim: RecapText.title(recap.period))
                .font(.gradely(size: 36, weight: .bold, relativeTo: .largeTitle))
                .lineLimit(2)
                .minimumScaleFactor(0.6)
                .recapReveal(0.15)
            Spacer(minLength: Spacing.md)
            LazyVGrid(columns: [GridItem(.flexible(), alignment: .topLeading), GridItem(.flexible(), alignment: .topLeading)],
                      alignment: .leading, spacing: Spacing.xl) {
                ForEach(Array(summaryTiles.enumerated()), id: \.element.id) { offset, tile in
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        Text(verbatim: tile.title)
                            .font(.gradely(.subheadline).weight(.semibold))
                            .opacity(0.7)
                        Text(verbatim: tile.value)
                            .font(.gradely(.title2).weight(.bold))
                            .lineLimit(2)
                            .minimumScaleFactor(0.7)
                    }
                    .recapReveal(0.35 + Double(offset) * 0.12)
                }
            }
            RecapMarquee(text: "Gradey Recap   ·   " + RecapText.shortTitle(recap.period), tint: tint, angle: -4)
                .recapReveal(1.2, distance: 0)
            Spacer(minLength: Spacing.md)
        }
    }

    private struct SummaryTile: Identifiable {
        let title: String
        let value: String
        var id: String { title }
    }

    private var summaryTiles: [SummaryTile] {
        var tiles: [SummaryTile] = []
        if let average = recap.average {
            tiles.append(SummaryTile(title: AppL10n.string("recap.average.kicker"), value: GradeMath.formattedAverage(average)))
        }
        tiles.append(SummaryTile(title: AppL10n.string("recap.marks.kicker"), value: recap.markCount.formatted()))
        if let top = recap.topSubject {
            tiles.append(SummaryTile(title: AppL10n.string("recap.top.kicker"), value: top.name))
        }
        if let absence = recap.absence {
            tiles.append(SummaryTile(title: AppL10n.string("recap.absence.kicker"), value: RecapText.hours(absence.counts.total)))
        }
        if let school = recap.school, school.hours > 0 {
            tiles.append(SummaryTile(title: AppL10n.string("recap.school.kicker"), value: RecapText.hours(school.hours)))
        } else if let timetable = recap.timetable {
            tiles.append(SummaryTile(title: AppL10n.string("recap.summary.canceled"), value: timetable.canceled.formatted()))
        }
        if let personality = recap.personality, recap.period.kind != .month {
            tiles.append(SummaryTile(title: AppL10n.string("recap.summary.personality"), value: RecapText.personalityTitle(personality)))
        }
        return tiles
    }

    // MARK: Pieces

    private func kicker(_ key: String.LocalizationValue) -> some View {
        kicker(verbatim: AppL10n.string(key))
    }

    private func kicker(verbatim text: String) -> some View {
        Text(verbatim: text)
            .font(.gradely(.headline))
            .textCase(nil)
            .opacity(0.75)
            .accessibilityAddTraits(.isHeader)
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.gradely(.title3).weight(.medium))
            .opacity(0.8)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func factRow(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(verbatim: title)
                .font(.gradely(.subheadline).weight(.semibold))
                .opacity(0.7)
            Text(verbatim: value)
                .font(.gradely(.title2).weight(.bold))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A big number that counts up (or down, for averages) as the slide comes in.
struct RecapNumber: View {
    let value: Double
    var from: Double = 0
    var size: CGFloat = 120
    let format: (Double) -> String
    @Environment(\.recapSlideTime) private var time

    init(value: Double, from: Double = 0, size: CGFloat = 120, format: @escaping (Double) -> String) {
        self.value = value
        self.from = from
        self.size = size
        self.format = format
    }

    var body: some View {
        let progress = RecapMotion.easeOut(RecapMotion.progress(time, delay: 0.15, duration: 1.1))
        Text(verbatim: format(from + (value - from) * progress))
            .font(.gradely(size: size, weight: .bold, relativeTo: .largeTitle).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.4)
            .accessibilityLabel(Text(verbatim: format(value)))
    }
}
