import initSqlJs from "sql.js"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dataDir = path.join(__dirname, "../data")
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
const dbPath = path.join(dataDir, "property.sqlite")
let db

export async function initSchema() {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, "../node_modules/sql.js/dist", file)
  })
  if (fs.existsSync(dbPath)) {
    const buf = fs.readFileSync(dbPath)
    db = new SQL.Database(buf)
  } else {
    db = new SQL.Database()
  }
  db.exec(`
    create table if not exists buildings (
      id integer primary key autoincrement,
      name text,
      type text,
      units_per_floor integer,
      total_floors integer,
      building_no integer,
      unit_no integer,
      created_at text
    );
    create table if not exists households (
      id integer primary key autoincrement,
      building_id integer,
      floor integer,
      unit_number integer,
      name text,
      phone text,
      has_moved_in integer,
      has_parking integer,
      parking_spot text,
      license_plate text,
      has_paid_fee integer,
      created_at text,
      foreign key (building_id) references buildings(id)
    );
    create table if not exists parking_spots (
      id integer primary key autoincrement,
      household_id integer,
      spot text,
      created_at text,
      foreign key (household_id) references households(id)
    );
    create table if not exists plates (
      id integer primary key autoincrement,
      spot_id integer,
      plate text,
      created_at text,
      foreign key (spot_id) references parking_spots(id)
    );
    create index if not exists idx_households_building on households(building_id);
    create index if not exists idx_households_flags on households(has_moved_in, has_paid_fee, has_parking);
    create index if not exists idx_spots_household on parking_spots(household_id);
    create index if not exists idx_plates_spot on plates(spot_id);
  `)
  const cols = all("PRAGMA table_info(buildings)")
  const names = new Set(cols.map(c => c.name))
  if (!names.has("building_no")) db.exec("alter table buildings add column building_no integer")
  if (!names.has("unit_no")) db.exec("alter table buildings add column unit_no integer")
  persist()
}

function bindAndExec(sql, params = {}) {
  const stmt = db.prepare(sql)
  const bound = normalizeParams(params)
  stmt.bind(bound)
  const rows = []
  while (stmt.step()) rows.push(stmt.getAsObject())
  stmt.free()
  return rows
}

export function all(sql, params) {
  return bindAndExec(sql, params)
}

export function get(sql, params) {
  const rows = bindAndExec(sql, params)
  return rows[0] || null
}

export function run(sql, params) {
  const stmt = db.prepare(sql)
  const bound = normalizeParams(params)
  stmt.bind(bound)
  stmt.run()
  stmt.free()
  persist()
}

export function lastInsertId() {
  const row = get("select last_insert_rowid() as id")
  return row ? row.id : null
}

function persist() {
  const data = db.export()
  const buf = Buffer.from(data)
  fs.writeFileSync(dbPath, buf)
}

function normalizeParams(params) {
  if (!params || typeof params !== "object") return params
  const bound = {}
  for (const [k, v] of Object.entries(params)) {
    bound["$" + k] = v
  }
  return bound
}

export function runArr(sql, arr) {
  const stmt = db.prepare(sql)
  stmt.bind(arr)
  stmt.run()
  stmt.free()
  persist()
}

export function exec(sql) {
  db.exec(sql)
  persist()
}

export function runNamed(sql, params) {
  const bound = normalizeParams(params)
  db.run(sql, bound)
  persist()
}
