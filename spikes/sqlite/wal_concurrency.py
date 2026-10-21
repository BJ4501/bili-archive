"""SQLite WAL local concurrency: 1 writer process (BEGIN IMMEDIATE + busy_timeout)
+ N reader processes running concurrently; also two writers contending."""
import multiprocessing as mp, os, sqlite3, sys, time, tempfile
DB = os.path.join(tempfile.mkdtemp(), "wal.db")

def conn():
    c = sqlite3.connect(DB, timeout=10, isolation_level=None)
    c.execute("PRAGMA journal_mode=WAL"); c.execute("PRAGMA busy_timeout=10000"); c.execute("PRAGMA synchronous=NORMAL")
    return c

def writer(wid, n, q):
    c = conn(); errs = 0; t = time.time()
    for i in range(n):
        try:
            c.execute("BEGIN IMMEDIATE")
            c.execute("INSERT INTO dm(cid, content) VALUES (?, ?)", (wid, f"w{wid}-{i}"))
            time.sleep(0.002)  # hold the write lock a bit to force contention
            c.execute("COMMIT")
        except sqlite3.OperationalError as e:
            errs += 1; c.execute("ROLLBACK") if c.in_transaction else None
    q.put(("writer", wid, n, errs, round(time.time() - t, 2)))

def reader(rid, dur, q):
    c = conn(); n = 0; errs = 0; end = time.time() + dur; last = 0; mono = True
    while time.time() < end:
        try:
            cnt = c.execute("SELECT count(*) FROM dm").fetchone()[0]
            mono &= cnt >= last; last = cnt; n += 1
        except sqlite3.OperationalError:
            errs += 1
    q.put(("reader", rid, n, errs, mono))

if __name__ == "__main__":
    c = conn(); c.execute("CREATE TABLE dm(id INTEGER PRIMARY KEY, cid INT, content TEXT)")
    print("journal_mode:", c.execute("PRAGMA journal_mode").fetchone()[0], "sqlite", sqlite3.sqlite_version)
    q = mp.Queue()
    ps = [mp.Process(target=writer, args=(w, 500, q)) for w in range(2)]
    ps += [mp.Process(target=reader, args=(r, 3, q)) for r in range(4)]
    for p in ps: p.start()
    for p in ps: p.join()
    while not q.empty(): print(q.get())
    print("rows:", c.execute("SELECT count(*) FROM dm").fetchone()[0], "(expect 1000)")
