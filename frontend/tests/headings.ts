// The page's heading outline problems (#684): anything but one h1, and each level that skips one on the way down.
export function headingProblems(root: ParentNode = document.body): string[] {
  const levels = Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"), (heading) => ({
    level: Number(heading.tagName[1]),
    text: heading.textContent?.trim() ?? ""
  }));
  const h1Count = levels.filter(({ level }) => level === 1).length;
  const problems = h1Count === 1 ? [] : [`${h1Count} h1s`];
  levels.forEach(({ level, text }, index) => {
    const previous = index === 0 ? 0 : levels[index - 1].level;
    if (level > previous + 1) {
      problems.push(`h${previous} then h${level} "${text}"`);
    }
  });
  return problems;
}
