/** Pages of a list, the newest first. `of`: what is in it. */
export default function Pager({ of, page, pages, onPage }: { of: string; page: number; pages: number; onPage: (page: number) => void }) {
  const first = page === 0, last = page >= pages - 1;
  return (
    <nav className="row pager" aria-label={`Pages of ${of}`}>
      <button className="ghost" disabled={first} onClick={() => onPage(0)}>First</button>
      <button className="ghost" disabled={first} onClick={() => onPage(page - 1)}>Newer</button>
      <span className="muted small" role="status">Page {page + 1} of {pages}</span>
      <button className="ghost" disabled={last} onClick={() => onPage(page + 1)}>Older</button>
      <button className="ghost" disabled={last} onClick={() => onPage(pages - 1)}>Last</button>
    </nav>
  );
}
