import SwiftUI

/// The same picker opens the standard story from Marks and from the Club sheet.
struct CustomRecapPanel: View {
    let store: RecapStore
    let open: (RecapPeriod) -> Void
    @State private var first: Date
    @State private var last: Date
    private let today: Date
    private let earliest: Date

    init(store: RecapStore, open: @escaping (RecapPeriod) -> Void) {
        self.store = store
        self.open = open
        let date = RecapCalendar.calendar.startOfDay(for: store.now())
        today = date
        earliest = RecapCalendar.date(ReportCardPeriod(containing: date).startYear - RecapArchive.keptSchoolYears + 1, 9, 1)
        _first = State(initialValue: Self.start(days: 30, ending: date))
        _last = State(initialValue: date)
    }

    private static func start(days: Int, ending date: Date) -> Date {
        RecapCalendar.calendar.date(byAdding: .day, value: 1 - days, to: date) ?? date
    }

    var body: some View {
        let period = RecapPeriod.custom(from: first, through: last)
        let recap = store.summary(for: period)
        VStack(alignment: .leading, spacing: Spacing.md) {
            HStack {
                Text("recap.custom.title").font(.gradely(.headline))
                Spacer()
                Text(verbatim: "FIFTY").font(.gradely(.caption).weight(.bold)).tracking(1.5)
                    .foregroundStyle(Brand.primary)
            }
            HStack(spacing: Spacing.sm) {
                ForEach([7, 30, 100], id: \.self) { days in
                    let start = Self.start(days: days, ending: today)
                    let selected = start == first && last == today
                    Button {
                        last = today
                        first = start
                    } label: {
                        Text(verbatim: String(format: AppL10n.string("recap.custom.days"), String(days)))
                            .font(.gradely(.subheadline).weight(.medium))
                            .foregroundStyle(selected ? Brand.primary : Color.primary)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(selected ? Brand.primary.opacity(0.13) : Color.gradelyTertiaryFill,
                                        in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("customRecap\(days)")
                }
            }
            DatePicker("recap.custom.from", selection: $first, in: earliest...last, displayedComponents: .date)
            DatePicker("recap.custom.through", selection: $last, in: first...today, displayedComponents: .date)
            Text(verbatim: recap.hasContent ? RecapText.summary(recap) : AppL10n.string("recap.custom.empty"))
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("recap.custom.play") {
                if GradeyClubStore.shared.isFifty && recap.hasContent { open(period) }
            }
            .buttonStyle(PrimaryButtonStyle(showsGlow: false))
            .disabled(!recap.hasContent)
            .accessibilityIdentifier("customRecapPlay")
        }
        .environment(\.timeZone, Homework.timeZone)
        .environment(\.calendar, RecapCalendar.calendar)
        .accessibilityIdentifier("customRecapPanel")
    }
}
