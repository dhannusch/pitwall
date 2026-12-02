# Independent Pitwall design brief

Design a dashboard screen for Pitwall. Choose the visual direction and composition yourself using your assigned skill. You are working independently. Do not inspect previous mockups, screenshots, design reviews, HANDOFF.md, other agents' outputs, conversation history or memory. Do not ask other agents about their designs. The owner explicitly requested that your design be based only on project details. The parent has read the repository's required documentation; this neutral brief supplies the relevant product facts without prior visual decisions.

## Product

Pitwall is an open-source, self-hosted tool. A personal agent such as a Grok Bot hires the owner's logged-in Claude Code and Codex command-line tools to perform tasks on the agent's computer. The owner monitors the work from a dashboard on a phone or laptop. A computer can run several Claude Code and Codex sessions at the same time. Each session has its own job. The tools' subscription usage is shared across those jobs.

The dashboard is a Cloudflare Worker application. The computer maintains an outgoing connection to it. The owner needs to understand what is happening, who requested each task, which jobs need input and what capacity remains on each tool's plan.

## Information and behavior

- Show simultaneous jobs from both tools, including multiple jobs using the same tool. Represent each job unambiguously, with its task, hiring agent, state, most recent one-line activity and elapsed time.
- Job states: submitted, working, input-required, completed, canceled and failed. A worker question is answered by its hiring agent. The owner can inspect the thread and stop a job, but does not answer or steer from this version of the dashboard.
- Show recent finished jobs and their result summaries when useful.
- Codex reports used percentages for 5-hour and weekly windows, with reset times.
- Claude reports window status and reset times. It does not report used percentage. Missing readings remain unknown.
- Use the names Claude Code and Codex, and their official tool icons. The supplied assets may be copied from dashboard/src/ui/floor/assets/claude-code.png and codex.png without inspecting other UI files.
- The product name is Pitwall. This task does not include creating a new Pitwall logo.
- Full transcripts remain on the agent computer. The dashboard retains summaries, short activity lines, messages and results. Detailed transcripts may be streamed for inspection.
- The owner may have paired computers, a disconnected computer, or no paired computer yet. Include clear treatment of the main operating state and sensible empty/offline behavior.

## Prototype scenario

Use fictional data, identified as such in the review. Include six simultaneous jobs: three Claude Code jobs and three Codex jobs. Five are working and one needs its hiring agent's input. Include two recent completed jobs. You can write the sample task text yourself, grounded in software work. Do not invent percent-complete readings, costs or capabilities that the product does not provide.

Provide a full-fidelity, runnable local browser prototype of your proposed appearance. It should be usable on desktop and phone, support light and dark presentation, and let the reviewer exercise meaningful selection/filtering and job inspection. Prototype actions only modify fictional data. Make your own design decisions; there is no preferred palette, typography, layout, metaphor or reference product.

## Delivery and boundaries

Work only in your assigned output directory. Do not modify the live dashboard, shared documentation, scripts, other prototypes, Git configuration or branches. Do not commit, push, deploy or publish. Do not access credentials, login files or private application data. No actual worker jobs are needed.

Use plain HTML, CSS and JavaScript so the existing local server can serve your prototype. Self-host any assets you add and record their source/license. Provide index.html and a short README with your design rationale and intended interactions. Verify syntax and responsiveness. The parent will coordinate final browser screenshots. Do not use any browser automation outside the supplied CUA tool, and do not share browser handles or change other agents' tabs.

The repository's instructions prohibit naming tools that inspired the UI in repo files or commits. Keep skill attribution out of delivered files; report it to the parent in your final message instead.
