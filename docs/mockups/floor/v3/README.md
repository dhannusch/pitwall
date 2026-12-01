# Two new floor directions

Open [the interactive review](http://127.0.0.1:4173/v3/). These are full-fidelity browser prototypes of the proposed appearance. All job data is fictional. The live dashboard has not changed.

- **Studio:** saturated terracotta navigation, warm paper surfaces, Manrope type and six individual job cards. The current activity is part of each job.
- **Tempo:** a cobalt application bar, Geist type and parallel elapsed-activity lanes sharing a Now line. Every row is one job. Lane length represents observed duration, not completion progress.

Both include official tool icons, six concurrent jobs, a question for the hiring agent, plan usage separated from job activity, light and dark themes, working filters and job details. Job threads and stop are prototype interactions. A confirmed sample stop affects only the selected job. The question panel and counters update to match.

See [the brief](BRIEF.md) for product constraints, tokens and interaction decisions. Pitwall's own logo remains deferred.

## Review evidence

- Source syntax and whitespace checks passed.
- Browser checks covered wide desktop, intermediate and phone layouts in both themes. Actual CSS widths observed were 1440, 931, 698 and 354 pixels. No horizontal overflow was found. Six separate jobs were present in every unfiltered layout.
- Tool filtering reduced Claude jobs to three. Searching pairing reduced them to one. Empty search reset restored all six.
- Thread inspection showed both agent and worker messages. Canceling a stop preserved the job. Confirming stop left five other active jobs and cleared the question panel when its question job was stopped.
- Demo completion left five active jobs. Phone job details opened and closed. No browser console errors were observed.
- Contrast checks covered normal text, secondary text, navigation and status labels in both palettes. The low-contrast light navigation label was corrected. Tested text pairs meet 4.5:1.
- Demo elapsed updates pause while the document is hidden or the pause control is selected. Reduced-motion preferences start the demo paused and remove movement. Keyboard actions suppress press motion.

The screenshot names use requested viewport settings. The browser's zoom affected the actual CSS width, so the measured widths above are the verification record. Wide captures use full-page screenshots so every job is inspectable. Phone images show the initial viewport; the job list scrolls normally.

| Direction | Light desktop | Dark desktop | Light phone | Dark phone |
| --- | --- | --- | --- | --- |
| Studio | [View](screenshots/studio-1440-light.jpg) | [View](screenshots/studio-1440-dark.jpg) | [View](screenshots/studio-390-light.jpg) | [View](screenshots/studio-390-dark.jpg) |
| Tempo | [View](screenshots/tempo-1440-light.jpg) | [View](screenshots/tempo-1440-dark.jpg) | [View](screenshots/tempo-390-light.jpg) | [View](screenshots/tempo-390-dark.jpg) |

## Craft review

| Before | After | Why |
| --- | --- | --- |
| Tool containers implied one run per tool | Separate job cards or elapsed-activity lanes | Parallel work is visible directly |
| Neutral shell with small accent details | A committed navigation region and deliberate type | The directions have a visible identity |
| Some secondary UI text below 12 pixels | Secondary job metadata uses at least 12 pixels | Metadata remains legible |
| Low-contrast navigation secondary text | A lighter palette-matched label | Text contrast reaches 4.5:1 |
| Shared press motion for all input methods | Pointer press feedback, immediate keyboard actions | Repeated keyboard actions remain fast |

## Assets

Tool PNGs are the same unmodified official-extension icons already documented in `dashboard/src/ui/floor/assets/README.md`. Self-hosted Manrope and Geist fonts use the accompanying SIL Open Font Licenses. No external font or image requests are made while viewing the page.

P9 remains unmerged. Pick or revise a direction before replacing the real floor.
