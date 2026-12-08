import SwiftUI

/// Where the Marks stack goes: a subject, the report card and its past
/// terms, or the Gradey Recap list.
enum MarksRoute: Hashable {
    case subject(String)
    case reportCard
    case reportCardTerm(ReportCardTerm)
    case recap
}

struct SubjectsView: View {
    @State private var viewModel: SubjectsViewModel
    @State private var sortMode: SubjectSortMode = .focus
    @State private var path: [MarksRoute] = []
    /// Wide layouts only: the subject shown next to the list.
    @State private var selectedSubjectID: String?
    @Environment(\.gradelyUsesWideLayout) private var usesWideLayout
    private let siriSubjectID: String?
    private let siriRequestID: UUID?
    private let repository: SchoolRepository
    private let onOpenGradeyAI: () -> Void

    init(
        repository: SchoolRepository,
        historyRepository: GradeyHistoryRepository? = nil,
        trends: [SubjectGradeTrend] = [],
        snapshotStore: SchoolSnapshotStore? = nil,
        onOpenGradeyAI: @escaping () -> Void = {},
        siriSubjectID: String? = nil,
        siriRequestID: UUID? = nil
    ) {
        self.repository = repository
        self.siriSubjectID = siriSubjectID
        self.siriRequestID = siriRequestID
        self.onOpenGradeyAI = onOpenGradeyAI
        let model = SubjectsViewModel(repository: repository, historyRepository: historyRepository, snapshotStore: snapshotStore)
        model.trends = trends
        _viewModel = State(initialValue: model)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if viewModel.isLoading && viewModel.subjects.isEmpty {
                    ContentUnavailableView {
                        ProgressView()
                            .controlSize(.large)
                    } description: {
                        Text("subjects.loading")
                    }
                    .accessibilityIdentifier("subjectsLoadingView")
                } else if let errorMessage = viewModel.errorMessage, viewModel.subjects.isEmpty {
                    ContentUnavailableView {
                        GradelyLabel(AppL10n.string("error.title"), systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(errorMessage)
                    } actions: {
                        Button(AppL10n.string("action.retry")) {
                            Task { await viewModel.refresh(forceRefresh: true) }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    .accessibilityIdentifier("subjectsErrorView")
                } else if viewModel.subjects.isEmpty {
                    ContentUnavailableView {
                        GradelyLabel(
                            AppL10n.string("subjects.empty.title"),
                            systemImage: "list.bullet.rectangle",
                            iconSize: 28
                        )
                    } description: {
                        Text("subjects.empty.message")
                    }
                    .accessibilityIdentifier("subjectsEmptyView")
                } else {
                    marksDashboard
                }
            }
            .navigationTitle(AppL10n.string("subjects.title"))
            .gradelyNavigationTitleDisplayMode(.inline)
            .toolbar {
                // Beside the list, the selected subject's page brings its
                // own Gradey AI button; general chat stays on the other tabs
                // (and ⌘K on the Mac).
                #if !os(macOS)
                if !usesWideLayout {
                    if GradeyAIAvailability.isEnabled {
                        ToolbarItem(placement: .gradelyTopBarLeading) {
                            GradeyAIToolbarButton(onOpen: onOpenGradeyAI)
                        }
                    }
                }
                #endif

                ToolbarItem(placement: .gradelyTopBarTrailing) {
                    Button {
                        Task { await viewModel.refresh(forceRefresh: true) }
                    } label: {
                        GradelyIcon(systemName: "arrow.clockwise")
                            .symbolEffect(.rotate, options: .repeating, isActive: viewModel.isRefreshing)
                    }
                    .disabled(viewModel.isLoading || viewModel.isRefreshing)
                    .accessibilityLabel(AppL10n.string("action.refresh"))
                    .accessibilityIdentifier("refreshButton")
                }

                #if !os(macOS)
                ToolbarItem(placement: .gradelyTopBarTrailing) {
                    AccountSettingsButton()
                }
                #endif
            }
            .navigationDestination(for: MarksRoute.self) { route in
                switch route {
                case .subject(let subjectID):
                    if let subject = viewModel.subjects.first(where: { $0.id == subjectID }) {
                        SubjectDetailView(viewModel: SubjectDetailViewModel(subject: subject, absence: viewModel.absence(for: subject), repository: repository,
                            trend: trend(for: subject),
                            prepared: viewModel.snapshotStore?.preparedCalculations[subject.id]), snapshotStore: viewModel.snapshotStore)
                    } else { ContentUnavailableView("detail.intelligence.subjectUnavailable", systemImage: "book.closed") }
                case .reportCard:
                    ReportCardView(subjects: viewModel.subjects, prepared: preparedCalculations, repository: repository)
                case .reportCardTerm(let term):
                    ReportCardTermView(term: term)
                case .recap:
                    if let recapStore = viewModel.snapshotStore?.recapStore {
                        RecapHubView(store: recapStore)
                    }
                }
            }
            .onChange(of: siriSubjectID) { _, id in if id == nil { path = [] } }
            .onChange(of: usesWideLayout) { _, isWide in
                // Unfolding with a subject open shows it beside the list.
                guard isWide, case .subject(let subjectID)? = path.last else { return }
                selectedSubjectID = subjectID
                path = []
            }
            .onChange(of: siriRequestID) { showSiriSubject() }
            .onChange(of: viewModel.snapshotStore?.revision) { viewModel.applySharedSnapshot() }
            .task {
                await viewModel.loadIfNeeded()
                if siriSubjectID != nil { showSiriSubject() }
            }
            .gradelyOnRefreshCommand { await viewModel.refresh(forceRefresh: true) }
        }
    }

    @ViewBuilder
    private var marksDashboard: some View {
        if usesWideLayout {
            HStack(spacing: 0) {
                marksList(selection: $selectedSubjectID)
                    .frame(width: 380)

                Divider()

                selectedSubjectDetail
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .gradelyScreenBackground()
            .onAppear(perform: selectFirstSubjectIfNeeded)
            .onChange(of: viewModel.subjects.map(\.id)) { selectFirstSubjectIfNeeded() }
        } else {
            marksList(selection: nil)
                .gradelyScreenBackground()
        }
    }

    private func marksList(selection: Binding<String?>?) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Spacing.xl) {
                if viewModel.isRefreshing {
                    HStack(spacing: Spacing.sm) {
                        ProgressView()
                        Text("subjects.refreshing")
                            .font(.gradely(.subheadline))
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, Spacing.xs)
                }

                MarksHero(viewModel: viewModel)

                if repository.supportsReportCards {
                    MarksReportCardRow(
                        estimates: ReportCardEstimate.estimates(subjects: viewModel.subjects, prepared: preparedCalculations, written: nil),
                        period: ReportCardPeriod(containing: Date())
                    )
                }

                if let recapStore = viewModel.snapshotStore?.recapStore {
                    MarksRecapRow(store: recapStore)
                }

                if viewModel.hasLocalAbsenceAdjustments {
                    GradelyLabel(AppL10n.string("absence.title") + " · " + AppL10n.string("absence.override.adjusted"), systemImage: "eye.slash")
                        .font(.gradely(.caption))
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("subjectsAbsenceAdjusted")
                }

                SubjectDirectory(
                    subjects: displayedSubjects,
                    sortMode: $sortMode,
                    selection: selection,
                    snapshotStore: viewModel.snapshotStore,
                    absence: { viewModel.absence(for: $0) }
                )
            }
            .padding(Spacing.lg)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .refreshable {
            await viewModel.refresh(forceRefresh: true)
        }
        .accessibilityIdentifier("subjectsList")
    }

    @ViewBuilder
    private var selectedSubjectDetail: some View {
        if let subject = viewModel.subjects.first(where: { $0.id == selectedSubjectID }) {
            SubjectDetailView(
                viewModel: SubjectDetailViewModel(
                    subject: subject,
                    absence: viewModel.absence(for: subject),
                    repository: repository,
                    trend: trend(for: subject),
                    prepared: viewModel.snapshotStore?.preparedCalculations[subject.id]
                ),
                snapshotStore: viewModel.snapshotStore,
                isEmbedded: true
            )
            .id(subject.id)
        }
    }

    private func selectFirstSubjectIfNeeded() {
        guard !viewModel.subjects.contains(where: { $0.id == selectedSubjectID }) else { return }
        selectedSubjectID = displayedSubjects.first?.id
    }

    private func showSiriSubject() {
        if usesWideLayout {
            if let siriSubjectID { selectedSubjectID = siriSubjectID }
        } else {
            path = siriSubjectID.map { [.subject($0)] } ?? []
        }
    }

    private var preparedCalculations: [String: PreparedGradeCalculation] {
        viewModel.snapshotStore?.preparedCalculations ?? [:]
    }

    private var displayedSubjects: [Subject] {
        let subjects = viewModel.subjects
        switch sortMode {
        case .focus:
            let summaries = viewModel.snapshotStore?.subjectInsights ?? []
            let scores = summaries.reduce(into: [String: Double]()) { scores, summary in
                scores[summary.subjectID] = (summary.currentAverage ?? 0) + max(summary.trendDelta ?? 0, 0) * 2
                    + (summary.upcomingEvents.isEmpty ? 0 : 2)
            }
            return subjects.sorted {
                let firstScore = scores[$0.id] ?? GradeMath.subjectAverage($0) ?? 0
                let secondScore = scores[$1.id] ?? GradeMath.subjectAverage($1) ?? 0
                if firstScore == secondScore {
                    return $0.trimmedName.localizedCaseInsensitiveCompare($1.trimmedName) == .orderedAscending
                }
                return firstScore > secondScore
            }
        case .average:
            return subjects.sorted {
                let firstAverage = GradeMath.subjectAverage($0) ?? .greatestFiniteMagnitude
                let secondAverage = GradeMath.subjectAverage($1) ?? .greatestFiniteMagnitude
                if firstAverage == secondAverage {
                    return $0.trimmedName.localizedCaseInsensitiveCompare($1.trimmedName) == .orderedAscending
                }
                return firstAverage < secondAverage
            }
        case .date:
            // The timeline lists marks, not subjects; this order only picks
            // the subject a wide layout opens first.
            return subjects.sorted {
                $0.trimmedName.localizedCaseInsensitiveCompare($1.trimmedName) == .orderedAscending
            }
        }
    }

    private func trend(for subject: Subject) -> SubjectGradeTrend? {
        viewModel.trends.first { trend in
            trend.subjectID == subject.id
                || trend.subjectName?.caseInsensitiveCompare(subject.trimmedName) == .orderedSame
                || trend.subjectAbbrev?.caseInsensitiveCompare(subject.trimmedAbbrev) == .orderedSame
        }
    }

}

// MARK: - Sort

private enum SubjectSortMode: String, CaseIterable, Identifiable, Hashable {
    case focus
    case average
    /// Every mark from every subject on one timeline, newest day first.
    case date

    var id: String { rawValue }

    var title: String {
        switch self {
        case .focus: AppL10n.string("marks.sort.focus")
        case .average: AppL10n.string("marks.sort.average")
        case .date: AppL10n.string("marks.sort.date")
        }
    }
}

// MARK: - Mark timeline

/// A mark on the Date timeline, with the subject it belongs to.
private struct MarkTimelineEntry: Identifiable {
    let mark: Mark
    let subject: Subject
    let date: Date?

    var id: String { subject.id + "-" + mark.id }
}

/// One day of the Date timeline; `date` is nil for marks without a usable date.
private struct MarkTimelineDay: Identifiable {
    let date: Date?
    let entries: [MarkTimelineEntry]

    var id: String { date.map { String($0.timeIntervalSinceReferenceDate) } ?? "undated" }

    /// Same day titles as the Planner: "Today", then "Monday 1. 12.".
    var title: String {
        guard let date else { return AppL10n.string("marks.timeline.undated") }
        if Calendar.current.isDateInToday(date) { return AppL10n.string("timetable.today") }
        let weekday = date.formatted(Date.FormatStyle(locale: AppLanguageOverride.locale).weekday(.wide))
        return weekday.prefix(1).uppercased() + weekday.dropFirst() + " " + SchoolDateFormatting.shortDate(date)
    }

    /// Every mark from every subject grouped by day, newest first; marks
    /// without a usable date come last. One row per mark id, the latest edit
    /// winning, as on the subject page.
    static func days(for subjects: [Subject], calendar: Calendar = .current) -> [MarkTimelineDay] {
        let entries = subjects.flatMap { subject in
            Dictionary(grouping: subject.marks, by: \.id).values.compactMap { records in
                records.max { ($0.editDate ?? "", $0.markText) < ($1.editDate ?? "", $1.markText) }
            }.map { MarkTimelineEntry(mark: $0, subject: subject, date: MarkDateFormatter.date(from: $0.markDate)) }
        }
        return Dictionary(grouping: entries) { $0.date.map(calendar.startOfDay(for:)) }
            .map { day, entries in
                MarkTimelineDay(date: day, entries: entries.sorted { lhs, rhs in
                    if lhs.date != rhs.date {
                        return (lhs.date ?? .distantPast) > (rhs.date ?? .distantPast)
                    }
                    let order = lhs.subject.trimmedName.localizedCaseInsensitiveCompare(rhs.subject.trimmedName)
                    return order == .orderedSame ? lhs.mark.id < rhs.mark.id : order == .orderedAscending
                })
            }
            .sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
    }
}

// MARK: - Hero

private struct MarksHero: View {
    let viewModel: SubjectsViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("marks.hero.average")
                .font(.gradely(.subheadline).weight(.semibold))
                .foregroundStyle(.secondary)

            HStack(alignment: .firstTextBaseline, spacing: Spacing.md) {
                Text(GradeMath.formattedAverage(viewModel.overallAverage))
                    .font(.gradely(size: 52, weight: .bold).monospacedDigit())
                    .foregroundStyle(GradeMath.band(for: viewModel.overallAverage).foregroundColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)

                Text(
                    String.localizedStringWithFormat(AppL10n.string("marks.hero.subjectCount"), viewModel.subjects.count)
                        + " · "
                        + String.localizedStringWithFormat(AppL10n.string("subject.markCount"), viewModel.totalMarks)
                )
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Spacing.xs)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("marksHeroCard")
    }
}

// MARK: - Subject directory

private struct SubjectDirectory: View {
    let subjects: [Subject]
    @Binding var sortMode: SubjectSortMode
    /// When set, rows select a subject shown beside the list (wide layouts)
    /// instead of pushing its page.
    let selection: Binding<String?>?
    let snapshotStore: SchoolSnapshotStore?
    let absence: (Subject) -> AbsencePerSubject?

    var body: some View {
        if sortMode == .date {
            timeline
        } else {
            subjectList
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: Spacing.md) {
            PlainSectionTitle("marks.directory.title")

            Spacer(minLength: 0)

            Picker(AppL10n.string("marks.sort.label"), selection: $sortMode) {
                ForEach(SubjectSortMode.allCases) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .frame(maxWidth: 240)
            .accessibilityIdentifier("subjectsSortPicker")
        }
    }

    /// The Date sort: the header, then one section per day with that day's
    /// marks from every subject. A row opens its subject.
    private var timeline: some View {
        let days = MarkTimelineDay.days(for: subjects)

        return VStack(alignment: .leading, spacing: Spacing.xl) {
            header
                .padding(.horizontal, Spacing.xs)

            if days.isEmpty {
                Text("subjects.empty.title")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, Spacing.xs)
                    .accessibilityIdentifier("markTimelineEmpty")
            }

            ForEach(days) { day in
                PlainSection {
                    Text(verbatim: day.title)
                        .font(.gradely(.subheadline).weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                } content: {
                    ForEach(day.entries) { entry in
                        Group {
                            if let selection {
                                Button {
                                    selection.wrappedValue = entry.subject.id
                                } label: {
                                    TimelineMarkRow(entry: entry, showsChevron: false)
                                }
                            } else {
                                NavigationLink(value: MarksRoute.subject(entry.subject.id)) {
                                    TimelineMarkRow(entry: entry)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("markTimelineRow-\(entry.id)")
                    }
                }
            }
        }
    }

    private var subjectList: some View {
        PlainSection {
            header
        } content: {
            ForEach(subjects) { subject in
                Group {
                    if let selection {
                        Button {
                            selection.wrappedValue = subject.id
                        } label: {
                            SubjectRow(
                                subject: subject,
                                absence: absence(subject),
                                prepared: snapshotStore?.preparedCalculations[subject.id],
                                showsChevron: false
                            )
                            .background {
                                if selection.wrappedValue == subject.id {
                                    RoundedRectangle(cornerRadius: Radius.sm, style: .continuous)
                                        .fill(Brand.primary.opacity(0.12))
                                        .padding(.horizontal, -Spacing.sm)
                                        .padding(.vertical, -Spacing.sm)
                                }
                            }
                        }
                        .accessibilityAddTraits(selection.wrappedValue == subject.id ? .isSelected : [])
                    } else {
                        // By id, so an open subject can move beside the list
                        // when the screen widens.
                        NavigationLink(value: MarksRoute.subject(subject.id)) {
                            SubjectRow(
                                subject: subject,
                                absence: absence(subject),
                                prepared: snapshotStore?.preparedCalculations[subject.id]
                            )
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("subjectRow-\(subject.id)")
            }
        }
    }
}

private struct SubjectRow: View {
    let subject: Subject
    let absence: AbsencePerSubject?
    var prepared: PreparedGradeCalculation? = nil
    var showsChevron = true

    var body: some View {
        let average = prepared == nil ? GradeMath.subjectAverage(subject) : prepared?.displayAverage
        let band = GradeMath.band(for: average)

        HStack(alignment: .center, spacing: Spacing.md) {
            SubjectAbbrevBadge(text: abbrev, band: band)

            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(subject.trimmedName)
                    .font(.gradely(.headline))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.78)

                HStack(spacing: Spacing.sm) {
                    Text(String.localizedStringWithFormat(AppL10n.string("subject.markCount"), subject.marks.count))
                        .font(.gradely(.subheadline))
                        .foregroundStyle(.secondary)

                    if let latestMark = subject.marks.first {
                        InlineMark(text: latestMark.displayText, band: GradeMath.band(for: latestMark))
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.74)
            }

            Spacer(minLength: Spacing.sm)

            VStack(alignment: .trailing, spacing: Spacing.xs) {
                Text(GradeMath.formattedAverage(average))
                    .font(.gradely(.title3).weight(.bold).monospacedDigit())
                    .foregroundStyle(band.foregroundColor)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)

                if let absence {
                    Text(String(format: AppL10n.string("marks.row.absencePercent"), absence.absencePercentage))
                        .font(.gradely(.caption).weight(.semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
            }

            if showsChevron {
                GradelyIcon(systemName: "chevron.right")
                    .font(.gradely(.caption).weight(.bold))
                    .foregroundStyle(.tertiary)
            }
        }
        .contentShape(Rectangle())
    }

    private var abbrev: String {
        let trimmed = subject.trimmedAbbrev
        return trimmed.isEmpty ? String(subject.trimmedName.prefix(2)).uppercased() : trimmed
    }
}

/// A row on the Date timeline: the subject, the mark's caption and the mark.
private struct TimelineMarkRow: View {
    let entry: MarkTimelineEntry
    var showsChevron = true

    var body: some View {
        HStack(alignment: .center, spacing: Spacing.md) {
            GradeBadge(text: entry.mark.displayText, band: GradeMath.band(for: entry.mark), size: .small)

            VStack(alignment: .leading, spacing: Spacing.xs) {
                HStack(alignment: .firstTextBaseline, spacing: Spacing.xs + 2) {
                    Text(entry.subject.trimmedName)
                        .font(.gradely(.headline))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.78)

                    if entry.mark.isNew {
                        Circle()
                            .fill(Brand.primary)
                            .frame(width: 7, height: 7)
                            .accessibilityElement()
                            .accessibilityLabel(AppL10n.string("New mark"))
                    }
                }

                if let caption {
                    Text(caption)
                        .font(.gradely(.subheadline))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: Spacing.sm)

            if showsChevron {
                GradelyIcon(systemName: "chevron.right")
                    .font(.gradely(.caption).weight(.bold))
                    .foregroundStyle(.tertiary)
            }
        }
        .contentShape(Rectangle())
    }

    /// The caption, else the topic; nothing when the teacher left both empty.
    private var caption: String? {
        [entry.mark.caption, entry.mark.theme]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
    }
}

private struct SubjectAbbrevBadge: View {
    let text: String
    let band: GradeBand

    var body: some View {
        Text(text)
            .font(.gradely(.subheadline).weight(.bold))
            .foregroundStyle(band.foregroundColor)
            .lineLimit(1)
            .minimumScaleFactor(0.55)
            .frame(width: 44, height: 40)
            .background(band.soft, in: RoundedRectangle(cornerRadius: Radius.sm, style: .continuous))
    }
}

private struct InlineMark: View {
    let text: String
    let band: GradeBand

    var body: some View {
        Text(text)
            .font(.gradely(.caption).weight(.bold).monospacedDigit())
            .foregroundStyle(band.foregroundColor)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.horizontal, Spacing.sm)
            .padding(.vertical, 3)
            .background(band.soft, in: Capsule())
    }
}

#Preview("Light") {
    SubjectsView(
        repository: SchoolRepository(
            client: MockBakalariClient(),
            sessionStore: InMemorySessionStore(session: PreviewData.expiredSession),
            marksCache: InMemoryMarksCache(cachedMarks: CachedMarks(marksResponse: PreviewData.marksResponse, cachedAt: Date()))
        ),
        trends: PreviewData.subjectGradeTrends
    )
}

#Preview("Dark") {
    SubjectsView(
        repository: SchoolRepository(
            client: MockBakalariClient(),
            sessionStore: InMemorySessionStore(session: PreviewData.expiredSession),
            marksCache: InMemoryMarksCache(cachedMarks: CachedMarks(marksResponse: PreviewData.marksResponse, cachedAt: Date()))
        ),
        trends: PreviewData.subjectGradeTrends
    )
    .preferredColorScheme(.dark)
}
