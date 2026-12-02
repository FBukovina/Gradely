import Foundation

/// Fuller demo data for App Store screenshots (`-uiTestingShowcase` with
/// `-uiTestingMockAPI -uiTestingRecapData`): a full school week and absence for
/// every subject. Subjects match the Recap demo marks, so Marks, Timetable and
/// the per-subject Absence list all show the same seven subjects.
extension PreviewData {
    static let showcaseLaunchArgument = "-uiTestingShowcase"

    static var isShowcase: Bool {
        ProcessInfo.processInfo.arguments.contains(showcaseLaunchArgument)
    }

    /// `-uiTestingHideRecapEntry` (mock API only): no Recap tile on Today and
    /// Marks, so screenshots of those screens show the screen itself.
    static var hidesRecapEntry: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        return arguments.contains("-uiTestingMockAPI") && arguments.contains("-uiTestingHideRecapEntry")
    }

    /// Added after the Recap demo's three subjects (Fyzika, Matematika, Dějepis),
    /// all with lower shares, so the Recap stories stay the same.
    static let showcaseAbsencePerSubject = [
        AbsencePerSubject(subjectName: "Tělesná výchova", lessonsCount: 40, base: 3, late: 0, soon: 0, school: 0, distanceTeaching: 0),
        AbsencePerSubject(subjectName: "Biologie", lessonsCount: 50, base: 3, late: 0, soon: 0, school: 0, distanceTeaching: 0),
        AbsencePerSubject(subjectName: "Český jazyk", lessonsCount: 60, base: 3, late: 1, soon: 0, school: 0, distanceTeaching: 0),
        AbsencePerSubject(subjectName: "Anglický jazyk", lessonsCount: 50, base: 2, late: 0, soon: 0, school: 0, distanceTeaching: 0)
    ]

    static let showcaseTimetableResponse = TimetableResponse(
        hours: [
            TimetableHour(id: 1, caption: "1", beginTime: "8:00", endTime: "8:45"),
            TimetableHour(id: 2, caption: "2", beginTime: "8:55", endTime: "9:40"),
            TimetableHour(id: 3, caption: "3", beginTime: "10:00", endTime: "10:45"),
            TimetableHour(id: 4, caption: "4", beginTime: "10:55", endTime: "11:40"),
            TimetableHour(id: 5, caption: "5", beginTime: "11:50", endTime: "12:35"),
            TimetableHour(id: 6, caption: "6", beginTime: "12:45", endTime: "13:30"),
            TimetableHour(id: 7, caption: "7", beginTime: "13:40", endTime: "14:25")
        ],
        days: showcaseDays,
        subjects: [
            TimetableEntity(id: "math", abbrev: "M", name: "Matematika"),
            TimetableEntity(id: "czech", abbrev: "ČJ", name: "Český jazyk"),
            TimetableEntity(id: "eng", abbrev: "AJ", name: "Anglický jazyk"),
            TimetableEntity(id: "phys", abbrev: "F", name: "Fyzika"),
            TimetableEntity(id: "hist", abbrev: "D", name: "Dějepis"),
            TimetableEntity(id: "bio", abbrev: "Bi", name: "Biologie"),
            TimetableEntity(id: "pe", abbrev: "Tv", name: "Tělesná výchova")
        ],
        teachers: [
            TimetableEntity(id: "t-novak", abbrev: "No", name: "Jan Novák"),
            TimetableEntity(id: "t-svobodova", abbrev: "Sv", name: "Eva Svobodová"),
            TimetableEntity(id: "t-dvorak", abbrev: "Dv", name: "Petr Dvořák"),
            TimetableEntity(id: "t-mala", abbrev: "Ma", name: "Lucie Malá")
        ],
        rooms: [
            TimetableEntity(id: "r-12", abbrev: "12", name: "Učebna 12"),
            TimetableEntity(id: "r-lab", abbrev: "Lab", name: "Laboratoř"),
            TimetableEntity(id: "r-aula", abbrev: "Aula", name: "Aula"),
            TimetableEntity(id: "r-tv", abbrev: "TV", name: "Tělocvična")
        ]
    )

    private static var showcaseDays: [TimetableDayDTO] {
        let plan: [[(String, String, String)]] = [
            // Monday
            [("math", "t-novak", "r-12"), ("czech", "t-svobodova", "r-12"), ("bio", "t-dvorak", "r-lab"),
             ("eng", "t-svobodova", "r-12"), ("hist", "t-mala", "r-12"), ("pe", "t-dvorak", "r-tv")],
            // Tuesday
            [("eng", "t-svobodova", "r-12"), ("math", "t-novak", "r-12"), ("phys", "t-novak", "r-lab"),
             ("czech", "t-svobodova", "r-12"), ("bio", "t-dvorak", "r-lab"), ("hist", "t-mala", "r-12"),
             ("pe", "t-dvorak", "r-tv")],
            // Wednesday
            [("bio", "t-dvorak", "r-12"), ("math", "t-novak", "r-12"), ("eng", "t-svobodova", "r-12"),
             ("phys", "t-novak", "r-lab"), ("czech", "t-svobodova", "r-12"), ("hist", "t-mala", "r-12")],
            // Thursday
            [("czech", "t-svobodova", "r-12"), ("math", "t-novak", "r-12"), ("pe", "t-dvorak", "r-tv"),
             ("bio", "t-dvorak", "r-lab"), ("eng", "t-svobodova", "r-12"), ("phys", "t-novak", "r-lab"),
             ("hist", "t-mala", "r-12")],
            // Friday
            [("math", "t-novak", "r-12"), ("eng", "t-svobodova", "r-12"), ("czech", "t-svobodova", "r-12"),
             ("hist", "t-mala", "r-12"), ("phys", "t-novak", "r-lab"), ("bio", "t-dvorak", "r-lab")]
        ]
        let themes: [String: String] = [
            "math": "Goniometrické funkce", "czech": "Romantismus", "eng": "Past perfect",
            "phys": "Elektrický proud", "hist": "Průmyslová revoluce", "bio": "Buněčné dělení"
        ]
        let homework: [String: [String]] = ["math": ["hw-math-1"], "czech": ["hw-czech-1"], "bio": ["hw-bio-1"], "eng": ["hw-eng-1"]]

        return plan.enumerated().map { dayIndex, lessons in
            let dayOfWeek = dayIndex + 1
            let atoms = lessons.enumerated().map { lessonIndex, lesson -> TimetableAtom in
                let (subject, teacher, room) = lesson
                let hour = lessonIndex + 1
                var change: TimetableChange?
                var roomID = room
                var teacherID = teacher
                switch (dayOfWeek, hour) {
                case (2, 4):
                    change = TimetableChange(changeType: "Canceled", description: "Hodina odpadá – exkurze.")
                case (3, 1):
                    roomID = "r-aula"
                    change = TimetableChange(changeType: "RoomChanged", description: "Změna učebny: Aula.")
                case (4, 5):
                    teacherID = "t-novak"
                    change = TimetableChange(changeType: "Substitution", description: "Supluje Novák za Svobodovou.")
                default:
                    break
                }
                return TimetableAtom(
                    hourID: hour,
                    subjectID: subject,
                    teacherID: teacherID,
                    roomID: roomID,
                    change: change,
                    homeworkIDs: dayOfWeek == 1 || dayOfWeek == 3 ? homework[subject] ?? [] : [],
                    theme: themes[subject]
                )
            }
            return TimetableDayDTO(atoms: atoms, dayOfWeek: dayOfWeek, date: showcaseDayDate(dayOfWeek))
        }
    }

    /// Extra homework so the Planner fills a screen, due over the next week and a half.
    static func showcaseHomework(day: (Int) -> String) -> [HomeworkDTO] {
        let phys = HomeworkEntity(id: "phys", abbrev: "F", name: "Fyzika")
        let hist = HomeworkEntity(id: "hist", abbrev: "D", name: "Dějepis")
        let eng = HomeworkEntity(id: "eng", abbrev: "AJ", name: "Anglický jazyk")
        let czech = HomeworkEntity(id: "czech", abbrev: "ČJ", name: "Český jazyk")
        let novak = HomeworkEntity(id: "t-novak", abbrev: "No", name: "Jan Novák")
        let mala = HomeworkEntity(id: "t-mala", abbrev: "Ma", name: "Lucie Malá")
        let svobodova = HomeworkEntity(id: "t-svobodova", abbrev: "Sv", name: "Eva Svobodová")
        return [
            HomeworkDTO(id: "hw-phys-showcase", dateStart: day(-1), dateEnd: day(2),
                        content: "Laboratorní protokol: Ohmův zákon", hour: 4, subject: phys, teacher: novak),
            HomeworkDTO(id: "hw-hist-showcase", dateStart: day(-1), dateEnd: day(2),
                        content: "Přečíst kapitolu 5 a odpovědět na otázky", hour: 6, subject: hist, teacher: mala),
            HomeworkDTO(id: "hw-eng-showcase", dateStart: day(0), dateEnd: day(6),
                        content: "Workbook p. 34, exercises 1–4", hour: 3, subject: eng, teacher: svobodova),
            HomeworkDTO(id: "hw-czech-showcase", dateStart: day(0), dateEnd: day(8),
                        content: "Rozbor básně Máj, 1. zpěv", hour: 5, subject: czech, teacher: svobodova)
        ]
    }

    private static func showcaseDayDate(_ dayOfWeek: Int) -> String {
        let monday = TimetableDates.monday(of: Date())
        let date = TimetableDates.weekCalendar.date(byAdding: .day, value: dayOfWeek - 1, to: monday) ?? monday
        return TimetableDates.apiDateString(date)
    }
}
