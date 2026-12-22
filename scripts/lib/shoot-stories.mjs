// Pure parts of scripts/shoot-stories.mjs, split out so they are unit-tested (#2726).

/** Stories (not docs pages) whose title starts with `prefix`; "" means all. */
export const selectStories = (index, prefix = "") =>
  Object.values(index.entries).filter(
    (e) => e.type === "story" && e.title.startsWith(prefix),
  );

/** "Charts/BarChart" -> "Charts-BarChart": one folder per title. */
export const folderName = (title) => title.replaceAll("/", "-");
