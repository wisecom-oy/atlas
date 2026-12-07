/**
 * Lets the connector read the next delta page while the page before it is still being stored
 * (issue #796).
 *
 * A connector asks for the next page only once its page callback has returned. A callback that
 * stored its page before returning therefore left Graph idle for a whole page of downloads, and
 * left the downloads idle for a whole page read. Handing a page over here returns as soon as the
 * page before it is stored, with this page's storing started but not awaited, so the connector's
 * next read overlaps it.
 *
 * Pages are still stored one at a time and in delta order, and at most one page waits behind the
 * one being stored. The round's delta link is on its last page, so the caller must `drain` before
 * it treats the link as covering what was stored.
 */
export class DeltaPageLookahead<TPage> {
  private _stored: Promise<boolean> = Promise.resolve(true);

  /** `store_page` resolves false when the page was not stored in full, which stops the paging. */
  constructor(private readonly _store_page: (page: TPage) => Promise<boolean>) {}

  /**
   * Waits for the page before this one to be stored, then starts storing this one. Resolves false,
   * with this page not started, once a page was not stored in full; the connector then stops
   * paging. Rejects with the failure of the page before this one.
   */
  async hand_over(page: TPage): Promise<boolean> {
    if (!(await this._stored)) return false;
    const stored = this._store_page(page);
    // The next hand-over or `drain` awaits it. This handler only stops a failure that lands
    // before either of them from being reported as an unhandled rejection.
    stored.catch(() => undefined);
    this._stored = stored;
    return true;
  }

  /**
   * Resolves once the last page handed over is stored: true when every page was stored in full,
   * false when one was cut short. Rejects with that page's failure.
   */
  drain(): Promise<boolean> {
    return this._stored;
  }

  /**
   * Waits for the last page handed over to settle and resolves with its failure, or undefined when
   * it had none. For a caller that is already failing and must not leave a page still being stored.
   */
  async settle(): Promise<unknown> {
    try {
      await this._stored;
      return undefined;
    } catch (err) {
      return err;
    }
  }
}
