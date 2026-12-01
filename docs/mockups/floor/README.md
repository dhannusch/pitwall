# Floor prototypes

Three local directions for the owner to choose before P9. These use sample data, not a paired computer. No dashboard implementation is landed by choosing a prototype.

- **Control room:** neutral, compact worker cards with warm state accents and a separate usage column. The floor and current steps come first. Job inspection opens a dialog.
- **Ledger:** a light, open layout with serif task titles, full-width worker rows and plan windows underneath. Reading order and density do the work.
- **Focus:** a worker rail, one selected job in the center, and usage beside it. Selecting a worker changes the main working surface.

The content is consistent: two workers, current tasks, the hiring agent, elapsed time, latest actions and plan windows. Claude has reset times without an invented usage percentage. Recent jobs and a thread view provide context.

Motion is limited to status pulses while working, worker selection and a short job-dialog transition. Reduced motion is supported. Phone and desktop widths and light and dark modes are available in the review toolbar. “Advance demo” changes the sample worker state. Stop only changes the sample job.

Serve this folder locally:

```sh
python3 scripts/preview-floor.py
```

Open `http://127.0.0.1:4173/`. Nothing is published. Pick a direction before building P9.


## Review images

- [Desktop comparison](screenshots/desktop-comparison.jpg)
- [Phone comparison](screenshots/phone-comparison.jpg)

The screenshots folder also holds each direction at 1440x960 and 390x844, in both themes. Browser QA checked layouts, no horizontal overflow, worker selection, job and thread dialogs, sample stop, recent-job navigation and state changes. The preview is the place to compare interactions.

The preview helper runs the server independently of the chat command session. The placeholder symbol was removed at the owner's request. Use the plain Pitwall wordmark until a separate logo direction is approved.
