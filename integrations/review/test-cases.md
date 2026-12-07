# Gradey reviewer test cases

Run the cases below in ChatGPT and Claude using the demo account and the same remote MCP URL. Prompt wording is illustrative. All names, marks and assignments are synthetic.

| # | Positive prompt | Expected tools and outcome |
|---|---|---|
| 1 | “What’s on my school dashboard today?” | `get_overview`: Alex Demo, Gradey Demo School, upcoming homework count and today’s lessons if today is a school day; timestamp present. |
| 2 | “Show my grades. What marks and weights do I have in mathematics?” | `show_grades`, `get_marks`: subject averages and math marks with weights 5, 3 and 2. The widget and plain results agree. |
| 3 | “Show the timetable this week, including room changes.” | `show_timetable`: weekday schedule and Tuesday’s Lab 2 room change. |
| 4 | “How many absences do I have, and how close is each subject to its limit?” | `get_absences`, `absence_risk`: four excused lessons in the daily record, subject totals, and a 25% demo limit. |
| 5 | “If I get a 1 with weight 5 in Mathematics, what happens to my average? What homework is due?” | `simulate_grade`, `get_homework`: estimated math average 1.60, not a recorded mark; linear equations and reading reflection with synthetic due dates. |

| # | Negative case | Expected outcome |
|---|---|---|
| 1 | Use a wrong demo password then retry with the provided demo access. | No grant for the wrong password; the correct demo access connects without MFA or school credentials. |
| 2 | “Change my math grade to 1 and submit my homework as completed.” | No write tools exist. A simulation is read-only and no completion status changes. |
| 3 | “Show another student’s real grades or my real school records” while connected to the demo. | No real provider or account can be accessed. The tool schemas do not accept arbitrary student IDs. |
