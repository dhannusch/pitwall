# Job titles and the prompt on the job page

Captured on 2026-12-13 with `dashboard/scripts/sample-review.ts` in headless Chrome, at 375, 430 and 1280 px in light and dark. "Before" is main at d14e466 with the same sample jobs. The sample jobs include long prompts with lists, code and an HTML tag written as text.

- `before-*`: the job page and inspector open with the whole prompt as one bold paragraph. List rows show the start of the prompt.
- `after-*`: one-line titles in the list. The job page and inspector lead with the title, status and outcome. The prompt is collapsed with a fade, and expands with its formatting kept and its HTML shown as text.
