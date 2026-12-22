// Pure parts of scripts/shoot-stories.mjs, split out so they are unit-tested (#2726).

/** Stories (not docs pages) whose title starts with `prefix`; "" means all. */
export const selectStories = (index, prefix = "") =>
  Object.values(index.entries).filter(
    (e) => e.type === "story" && e.title.startsWith(prefix),
  );

/** "Charts/BarChart" -> "Charts-BarChart": one folder per title. */
export const folderName = (title) => title.replaceAll("/", "-");

/** A story taller than the viewport gets a viewport as tall as the story. */
export const viewportHeightFor = (height, scrollHeight) =>
  Math.max(height, scrollHeight);
