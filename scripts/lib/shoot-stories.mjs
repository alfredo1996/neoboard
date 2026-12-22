// Pure parts of scripts/shoot-stories.mjs, split out so they are unit-tested (#2726).

/** Stories (not docs pages) whose title starts with `prefix`; "" means all. */
export const selectStories = (index, prefix = "") =>
  Object.values(index.entries).filter(
    (e) => e.type === "story" && e.title.startsWith(prefix),
  );

/** "Charts/BarChart" -> "Charts-BarChart": one folder per title. */
export const folderName = (title) => title.replaceAll("/", "-");

// The root's own box can be shorter than its content (a child taller than the
// root, #2726): clip to whichever is larger so nothing is cropped.
export function rootClip(box, scrollWidth, scrollHeight) {
  return {
    x: box.x,
    y: box.y,
    width: Math.max(box.width, scrollWidth),
    height: Math.max(box.height, scrollHeight),
  };
}
