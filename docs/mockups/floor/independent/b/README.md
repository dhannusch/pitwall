# Pitwall dashboard prototype

Open `index.html` from the local mockup server. The prototype uses fictional data and has no backend.

The top band shows the computer connection and turns job-state counts into filters. The queue emphasizes each task and its latest activity, with the tool, hiring agent, status and elapsed time in aligned columns. On a phone, each row stacks into a tappable job summary. Plan usage has its own area because all jobs on a tool share one plan. Claude Code uses status labels. Codex uses numeric readings and meters.

- Select a state count or tool to filter the queue.
- Open a job to inspect its request, latest activity, question or result. The active job panel has a confirmation step for stopping the fictional job. Reloading restores the original jobs.
- Use the computer selector to try the connected, disconnected and unpaired states. Use the theme button to switch between light and dark.
- The two vendor icons are copies of the existing project assets in `dashboard/src/ui/floor/assets/`. Claude Code and Codex marks are owned by their respective vendors. The prototype uses them to identify the tools and includes no separate license grant. There are no externally loaded assets.
