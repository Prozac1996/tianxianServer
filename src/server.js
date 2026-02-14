import express from "express"
import path from "path"
import cors from "cors"
import bodyParser from "body-parser"
import { fileURLToPath } from "url"
import { initSchema, all, get, run, runArr, runNamed, lastInsertId } from "./db.js"
import ejsLayouts from "express-ejs-layouts"
import { Readable } from "stream"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
app.use(cors())
app.use(bodyParser.urlencoded({ extended: true }))
app.use(bodyParser.json())
app.set("view engine", "ejs")
app.set("views", path.join(__dirname, "../views"))
app.use(express.static(path.join(__dirname, "../public")))
app.use(ejsLayouts)
app.set("layout", "layout")

await initSchema()

app.get("/", (req, res) => {
  const totalHouseholds = get("select count(*) as c from households").c
  const movedIn = get("select count(*) as c from households where has_moved_in = 1").c
  const paidFee = get("select count(*) as c from households where has_paid_fee = 1").c
  const withParking = get("select count(*) as c from households where has_parking = 1").c
  const buildings = all("select * from buildings order by id desc")
  const { msg, ok } = req.query
  res.render("index", { title: "概览", stats: { totalHouseholds, movedIn, paidFee, withParking }, buildings, message: msg || "", ok: ok === "1" })
})

app.get("/households", (req, res) => {
  const { building_id, moved_in, paid_fee, q, msg, ok } = req.query
  let sql = "select h.*, (b.building_no||'号楼/'||b.unit_no||'单元') as building_name, group_concat(distinct ps.spot) as parking_spots, group_concat(distinct pl.plate) as license_plates from households h left join buildings b on b.id = h.building_id left join parking_spots ps on ps.household_id = h.id left join plates pl on pl.spot_id = ps.id"
  const where = []
  const params = {}
  if (building_id) {
    where.push("h.building_id = $building_id")
    params.building_id = Number(building_id)
  }
  if (moved_in === "1" || moved_in === "0") {
    where.push("h.has_moved_in = $moved_in")
    params.moved_in = Number(moved_in)
  }
  if (paid_fee === "1" || paid_fee === "0") {
    where.push("h.has_paid_fee = $paid_fee")
    params.paid_fee = Number(paid_fee)
  }
  if (q) {
    where.push("(h.name like $q or h.phone like $q or h.license_plate like $q or h.parking_spot like $q or ps.spot like $q or pl.plate like $q)")
    params.q = `%${q}%`
  }
  if (where.length) sql += " where " + where.join(" and ")
  sql += " group by h.id order by h.id desc"
  const items = all(sql, params)
  const buildings = all("select * from buildings order by id desc")
  res.render("households", { title: "住户", items, buildings, filters: { building_id, moved_in, paid_fee, q }, message: msg || "", ok: ok === "1", bodyClass: "page-households" })
})

app.get("/households/new", (req, res) => {
  const buildings = all("select * from buildings order by id desc")
  const defaults = {
    building_id: req.query.building_id ? Number(req.query.building_id) : "",
    floor: req.query.floor ? Number(req.query.floor) : "",
    unit_number: req.query.unit_number ? Number(req.query.unit_number) : ""
  }
  res.render("household_form", { title: "新增住户", item: null, buildings, spots: [], defaults, bodyClass: "page-household" })
})

app.get("/households/:id/edit", (req, res) => {
  const item = get("select * from households where id = $id", { id: Number(req.params.id) })
  const buildings = all("select * from buildings order by id desc")
  const spots = all("select * from parking_spots where household_id = $id order by id", { id: Number(req.params.id) })
  const richSpots = spots.map(s => {
    const plates = all("select plate from plates where spot_id = $id order by id", { id: s.id }).map(p => p.plate)
    return { id: s.id, spot: s.spot, plates }
  })
  res.render("household_form", { title: "编辑住户", item, buildings, spots: richSpots, bodyClass: "page-household" })
})

app.post("/households", (req, res) => {
  const params = mapHouseholdParams(req.body)
  run(
    "insert into households (building_id, floor, unit_number, name, phone, has_moved_in, has_parking, parking_spot, license_plate, has_paid_fee, created_at) values ($building_id, $floor, $unit_number, $name, $phone, $has_moved_in, $has_parking, $parking_spot, $license_plate, $has_paid_fee, strftime('%Y-%m-%d %H:%M:%S','now'))",
    params
  )
  const id = get("select id from households order by id desc limit 1").id
  const ensureArray = (v) => Array.isArray(v) ? v : (v == null ? [] : (typeof v === "object" ? Object.values(v) : [v]))
  const spots = ensureArray(req.body.spots)
  spots.forEach(s => {
    const spotVal = (s && typeof s === "object" && "spot" in s) ? s.spot : s
    const spot = String(spotVal || "").trim()
    if (!spot) return
    runNamed("insert into parking_spots (household_id, spot, created_at) values ($household_id, $spot, strftime('%Y-%m-%d %H:%M:%S','now'))", { household_id: id, spot })
    const sid = get("select id from parking_spots order by id desc limit 1").id
    const plates = ensureArray(s.plates)
    plates.forEach(pl => {
      const plate = String(pl || "").trim()
      if (!plate) return
      runNamed("insert into plates (spot_id, plate, created_at) values ($spot_id, $plate, strftime('%Y-%m-%d %H:%M:%S','now'))", { spot_id: sid, plate })
    })
  })
  res.redirect("/households/" + id + "/edit")
})

app.post("/households/:id", (req, res) => {
  const params = mapHouseholdParams(req.body)
  params.id = Number(req.params.id)
  run(
    "update households set building_id=$building_id, floor=$floor, unit_number=$unit_number, name=$name, phone=$phone, has_moved_in=$has_moved_in, has_parking=$has_parking, parking_spot=$parking_spot, license_plate=$license_plate, has_paid_fee=$has_paid_fee where id=$id",
    params
  )
  runNamed("delete from plates where spot_id in (select id from parking_spots where household_id=$id)", { id: params.id })
  runNamed("delete from parking_spots where household_id=$id", { id: params.id })
  const ensureArray = (v) => Array.isArray(v) ? v : (v == null ? [] : (typeof v === "object" ? Object.values(v) : [v]))
  const spots = ensureArray(req.body.spots)
  spots.forEach(s => {
    const spotVal = (s && typeof s === "object" && "spot" in s) ? s.spot : s
    const spot = String(spotVal || "").trim()
    if (!spot) return
    runNamed("insert into parking_spots (household_id, spot, created_at) values ($household_id, $spot, strftime('%Y-%m-%d %H:%M:%S','now'))", { household_id: params.id, spot })
    const sid = get("select id from parking_spots order by id desc limit 1").id
    const plates = ensureArray(s.plates)
    plates.forEach(pl => {
      const plate = String(pl || "").trim()
      if (!plate) return
      runNamed("insert into plates (spot_id, plate, created_at) values ($spot_id, $plate, strftime('%Y-%m-%d %H:%M:%S','now'))", { spot_id: sid, plate })
    })
  })
  res.redirect("/households/" + params.id + "/edit")
})

app.post("/buildings", (req, res) => {
  const params = {
    name: String(req.body.name || "").trim(),
    type: String(req.body.type || "").trim(),
    units_per_floor: Number(req.body.units_per_floor || 0),
    total_floors: Number(req.body.total_floors || 0),
    building_no: Number(req.body.building_no || 0),
    unit_no: Number(req.body.unit_no || 0)
  }
  runNamed(
    "insert into buildings (name, type, units_per_floor, total_floors, building_no, unit_no, created_at) values ($name, $type, $units_per_floor, $total_floors, $building_no, $unit_no, strftime('%Y-%m-%d %H:%M:%S','now'))",
    params
  )
  res.redirect("/buildings/config")
})

app.get("/buildings/config", (req, res) => {
  const buildings = all("select * from buildings order by id desc")
  res.render("building_config", { title: "楼栋配置", buildings, bodyClass: "" })
})

app.get("/buildings/:id/edit", (req, res) => {
  const item = get("select * from buildings where id = $id", { id: Number(req.params.id) })
  res.render("building_form", { title: "编辑楼栋", item })
})

app.post("/buildings/:id", (req, res) => {
  const params = {
    id: Number(req.params.id),
    name: String(req.body.name || "").trim(),
    type: String(req.body.type || "").trim(),
    units_per_floor: Number(req.body.units_per_floor || 0),
    total_floors: Number(req.body.total_floors || 0),
    building_no: Number(req.body.building_no || 0),
    unit_no: Number(req.body.unit_no || 0)
  }
  runNamed(
    "update buildings set name=$name, type=$type, units_per_floor=$units_per_floor, total_floors=$total_floors, building_no=$building_no, unit_no=$unit_no where id=$id",
    params
  )
  res.redirect("/")
})

app.post("/buildings/:id/delete", (req, res) => {
  const id = Number(req.params.id)
  const cnt = get("select count(*) as c from households where building_id = $id", { id })
  if (cnt && cnt.c > 0) {
    return res.redirect("/?msg=" + encodeURIComponent("楼栋下有住户，无法删除") + "&ok=0")
  }
  runNamed("delete from buildings where id=$id", { id })
  res.redirect("/?msg=" + encodeURIComponent("楼栋已删除") + "&ok=1")
})
app.post("/households/:id/delete", (req, res) => {
  const id = Number(req.params.id)
  runNamed("delete from plates where spot_id in (select id from parking_spots where household_id=$id)", { id })
  runNamed("delete from parking_spots where household_id=$id", { id })
  runNamed("delete from households where id=$id", { id })
  res.redirect("/households?msg=" + encodeURIComponent("住户已删除") + "&ok=1")
})

app.get("/buildings/:id/units", (req, res) => {
  const id = Number(req.params.id)
  const building = get("select * from buildings where id = $id", { id })
  if (!building) return res.status(404).send("楼栋不存在")
  const unitsPerFloor = Number(building.units_per_floor || 0) || 2
  const totalFloors = Number(building.total_floors || 0) || 0
  const labels = Array.from({ length: unitsPerFloor }, (_, i) => "户" + (i + 1))
  const allHs = all("select * from households where building_id=$id order by floor desc, unit_number asc", { id })
  const byFloor = new Map()
  allHs.forEach(h => {
    const f = Number(h.floor || 0)
    if (!byFloor.has(f)) byFloor.set(f, [])
    byFloor.get(f).push(h)
  })
  const floors = []
  for (let f = totalFloors; f >= 1; f--) {
    const hs = (byFloor.get(f) || []).slice().sort((a, b) => Number(a.unit_number) - Number(b.unit_number))
    const row = Array.from({ length: unitsPerFloor }, () => null)
    hs.forEach(h => {
      const num = Number(h.unit_number || 0)
      const idx = (num % 100) - 1
      if (idx >= 0 && idx < unitsPerFloor) {
        row[idx] = h
      }
    })
    floors.push({ floor: f, cells: row })
  }
  let orderLabels = labels
  const view = (req.query.view === "table") ? "table" : "grid"
  res.render("building_units", {
    title: "户型格子图",
    building,
    labels: orderLabels,
    floors,
    currentView: view,
    bodyClass: "page-units"
  })
})
app.get("/api/buildings", (req, res) => {
  const items = all("select * from buildings order by id desc")
  res.json(items)
})

app.post("/api/buildings", (req, res) => {
  const params = {
    name: String(req.body.name || "").trim(),
    type: String(req.body.type || "").trim(),
    units_per_floor: Number(req.body.units_per_floor || 0),
    total_floors: Number(req.body.total_floors || 0),
    building_no: Number(req.body.building_no || 0),
    unit_no: Number(req.body.unit_no || 0)
  }
  runNamed(
    "insert into buildings (name, type, units_per_floor, total_floors, building_no, unit_no, created_at) values ($name, $type, $units_per_floor, $total_floors, $building_no, $unit_no, strftime('%Y-%m-%d %H:%M:%S','now'))",
    params
  )
  const id = get("select id from buildings order by id desc limit 1").id
  res.json({ id })
})

app.get("/api/households", (req, res) => {
  const { building_id, moved_in, paid_fee, q } = req.query
  let sql = "select * from households"
  const where = []
  const params = {}
  if (building_id) {
    where.push("building_id = $building_id")
    params.building_id = Number(building_id)
  }
  if (moved_in === "1" || moved_in === "0") {
    where.push("has_moved_in = $moved_in")
    params.moved_in = Number(moved_in)
  }
  if (paid_fee === "1" || paid_fee === "0") {
    where.push("has_paid_fee = $paid_fee")
    params.paid_fee = Number(paid_fee)
  }
  if (q) {
    where.push("(name like $q or phone like $q or license_plate like $q or parking_spot like $q)")
    params.q = `%${q}%`
  }
  if (where.length) sql += " where " + where.join(" and ")
  sql += " order by id desc"
  const items = all(sql, params)
  res.json(items)
})

app.get("/api/households/:id", (req, res) => {
  const item = get("select * from households where id = $id", { id: Number(req.params.id) })
  if (!item) return res.status(404).json({ error: "not found" })
  res.json(item)
})

app.post("/api/households", (req, res) => {
  const params = mapHouseholdParams(req.body)
  run(
    "insert into households (building_id, floor, unit_number, name, phone, has_moved_in, has_parking, parking_spot, license_plate, has_paid_fee, created_at) values ($building_id, $floor, $unit_number, $name, $phone, $has_moved_in, $has_parking, $parking_spot, $license_plate, $has_paid_fee, strftime('%Y-%m-%d %H:%M:%S','now'))",
    params
  )
  const id = get("select id from households order by id desc limit 1").id
  res.json({ id })
})

app.put("/api/households/:id", (req, res) => {
  const params = mapHouseholdParams(req.body)
  params.id = Number(req.params.id)
  run(
    "update households set building_id=$building_id, floor=$floor, unit_number=$unit_number, name=$name, phone=$phone, has_moved_in=$has_moved_in, has_parking=$has_parking, parking_spot=$parking_spot, license_plate=$license_plate, has_paid_fee=$has_paid_fee where id=$id",
    params
  )
  res.json({ ok: true })
})

app.get("/api/stats", (req, res) => {
  const total = get("select count(*) as c from households").c
  const movedIn = get("select count(*) as c from households where has_moved_in = 1").c
  const paidFee = get("select count(*) as c from households where has_paid_fee = 1").c
  const withParking = get("select count(*) as c from households where has_parking = 1").c
  res.json({ total, movedIn, paidFee, withParking })
})

app.post("/api/ai/chat", async (req, res) => {
  try {
    const apiKey = process.env.ARK_API_KEY || process.env.VOLC_ARK_API_KEY || process.env.ARK_TOKEN || ""
    if (!apiKey) {
      res.status(500).json({ error: { code: "MissingApiKey", message: "服务器缺少 ARK_API_KEY 配置" } })
      return
    }
    const prompt = String((req.body && req.body.prompt) || "").trim()
    const useSearch = !!(req.body && req.body.enable_web_search)
    const toolGuide = [
      "当你从用户输入中能抽取到住户信息（楼号/单元/楼层/户序/姓名/电话/是否入住/是否有车位/车牌等）时，",
      "严格生成 unit_number = floor*100 + 户序（户1=01，户2=02，户3=03）。例如：8层第2户 → 802；17层第3户 → 1703。",
      "用户均是已入住未缴费",
      "请先输出如下工具调用片段（用于前端解析执行），随后可输出一句简短确认：",
      "<<<TOOL_CALL",
      "{\"action\":\"create_household\",\"data\":{\"building_no\":3,\"unit_no\":2,\"floor\":12,\"unit_number\":1203,\"name\":\"张三\",\"phone\":\"13800000000\",\"has_moved_in\":true,\"has_parking\":false,\"has_paid_fee\":false,\"spots\":[{\"spot\":\"A-001\",\"plates\":[\"京A12345\"]}]}}",
      ">>>",
      "若是修改信息，请输出：",
      "<<<TOOL_CALL",
      "{\"action\":\"update_household\",\"id\":1,\"data\":{\"phone\":\"13900000000\",\"has_paid_fee\":true}}",
      ">>>",
      "如需执行多个操作，可在同一条回复中连续输出多个 TOOL_CALL 片段，每个片段将单独执行。",
      "只在你确信字段齐全且可以执行时输出 TOOL_CALL；否则正常回答即可。"
    ].join("\n")
    const payload = {
      model: "doubao-seed-1-6-lite-251015",
      stream: true,
      tools: useSearch ? [{ type: "web_search", max_keyword: 3 }] : [],
      input: [
        { role: "user", content: [{ type: "input_text", text: toolGuide }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] }
      ]
    }
    const upstream = await fetch("https://ark.cn-beijing.volces.com/api/v3/responses", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    })
    if (!upstream.ok) {
      const text = await upstream.text()
      res.status(upstream.status).send(text || JSON.stringify({ error: { code: "UpstreamError", message: "上游服务错误" } }))
      return
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
    res.setHeader("Cache-Control", "no-cache")
    res.setHeader("Connection", "keep-alive")
    const reader = upstream.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      res.write(value)
    }
    res.end()
  } catch (e) {
    res.status(500).json({ error: { code: "ServerError", message: e && e.message ? e.message : "服务器错误" } })
  }
})

app.get("/api/ai/chat", (req, res) => {
  res.status(405).json({
    error: {
      code: "MethodNotAllowed",
      message: "请使用 POST 调用 /api/ai/chat，Body: { prompt, enable_web_search }，返回为流式文本"
    }
  })
})

app.post("/api/tools/households/create", (req, res) => {
  try {
    const bno = Number(req.body.building_no)
    const uno = Number(req.body.unit_no)
    if (!bno || !uno) return res.status(400).json({ error: "building_no/unit_no 必填" })
    let b = get("select * from buildings where building_no=$b and unit_no=$u", { b: bno, u: uno })
    if (!b) {
      runNamed("insert into buildings (name, type, units_per_floor, total_floors, building_no, unit_no, created_at) values ($name,$type,$upf,$tf,$b,$u,strftime('%Y-%m-%d %H:%M:%S','now'))", {
        name: "", type: "", upf: Number(req.body.units_per_floor || 0) || 0, tf: Number(req.body.total_floors || 0) || 0, b: bno, u: uno
      })
      b = get("select * from buildings where building_no=$b and unit_no=$u order by id desc limit 1", { b: bno, u: uno })
    }
    const floorNum = Number(req.body.floor || 0) || 0
    let unitNum = Number(req.body.unit_number || 0) || 0
    if (unitNum) {
      const suffix = unitNum % 100
      unitNum = floorNum * 100 + suffix
    }
    const params = {
      building_id: b.id,
      floor: floorNum,
      unit_number: unitNum,
      name: String(req.body.name || "").trim(),
      phone: String(req.body.phone || "").trim(),
      has_moved_in: req.body.has_moved_in ? 1 : 0,
      has_parking: req.body.has_parking ? 1 : 0,
      parking_spot: "",
      license_plate: "",
      has_paid_fee: req.body.has_paid_fee ? 1 : 0
    }
    run(
      "insert into households (building_id, floor, unit_number, name, phone, has_moved_in, has_parking, parking_spot, license_plate, has_paid_fee, created_at) values ($building_id, $floor, $unit_number, $name, $phone, $has_moved_in, $has_parking, $parking_spot, $license_plate, $has_paid_fee, strftime('%Y-%m-%d %H:%M:%S','now'))",
      params
    )
    const hid = get("select id from households order by id desc limit 1").id
    const ensureArray = (v) => Array.isArray(v) ? v : (v == null ? [] : (typeof v === "object" ? Object.values(v) : [v]))
    const spots = ensureArray(req.body.spots)
    spots.forEach(s => {
      const spotVal = (s && typeof s === "object" && "spot" in s) ? s.spot : s
      const spot = String(spotVal || "").trim()
      if (!spot) return
      runNamed("insert into parking_spots (household_id, spot, created_at) values ($household_id, $spot, strftime('%Y-%m-%d %H:%M:%S','now'))", { household_id: hid, spot })
      const sid = get("select id from parking_spots order by id desc limit 1").id
      const plates = ensureArray(s.plates)
      plates.forEach(pl => {
        const plate = String(pl || "").trim()
        if (!plate) return
        runNamed("insert into plates (spot_id, plate, created_at) values ($spot_id, $plate, strftime('%Y-%m-%d %H:%M:%S','now'))", { spot_id: sid, plate })
      })
    })
    res.json({ ok: true, id: hid, building_id: b.id })
  } catch (e) {
    res.status(500).json({ error: e && e.message ? e.message : "create error" })
  }
})

app.post("/api/tools/households/:id/update", (req, res) => {
  try {
    const id = Number(req.params.id)
    if (!id) return res.status(400).json({ error: "id 必填" })
    let building_id
    if (req.body.building_no && req.body.unit_no) {
      const bno = Number(req.body.building_no), uno = Number(req.body.unit_no)
      let b = get("select * from buildings where building_no=$b and unit_no=$u", { b: bno, u: uno })
      if (!b) {
        runNamed("insert into buildings (name, type, units_per_floor, total_floors, building_no, unit_no, created_at) values ($name,$type,$upf,$tf,$b,$u,strftime('%Y-%m-%d %H:%M:%S','now'))", {
          name: "", type: "", upf: Number(req.body.units_per_floor || 0) || 0, tf: Number(req.body.total_floors || 0) || 0, b: bno, u: uno
        })
        b = get("select * from buildings where building_no=$b and unit_no=$u order by id desc limit 1", { b: bno, u: uno })
      }
      building_id = b.id
    }
    // normalize floor & unit_number consistency if both provided
    const floorProvided = req.body.floor != null ? Number(req.body.floor || 0) : undefined
    const unitProvided = req.body.unit_number != null ? Number(req.body.unit_number || 0) : undefined
    let normalizedUnit = unitProvided
    if (floorProvided != null && unitProvided != null) {
      const suffix = (unitProvided || 0) % 100
      normalizedUnit = floorProvided * 100 + suffix
    }
    const params = {
      id,
      building_id: building_id,
      floor: floorProvided,
      unit_number: normalizedUnit,
      name: req.body.name != null ? String(req.body.name || "").trim() : undefined,
      phone: req.body.phone != null ? String(req.body.phone || "").trim() : undefined,
      has_moved_in: req.body.has_moved_in != null ? (req.body.has_moved_in ? 1 : 0) : undefined,
      has_parking: req.body.has_parking != null ? (req.body.has_parking ? 1 : 0) : undefined,
      parking_spot: undefined,
      license_plate: undefined,
      has_paid_fee: req.body.has_paid_fee != null ? (req.body.has_paid_fee ? 1 : 0) : undefined
    }
    const sets = []
    const vals = {}
    Object.keys(params).forEach(k => {
      if (k === "id") return
      if (params[k] !== undefined) { sets.push(k + "=$" + k); vals[k] = params[k] }
    })
    if (sets.length) {
      vals.id = id
      runNamed("update households set " + sets.join(", ") + " where id=$id", vals)
    }
    // replace spots/plates if provided
    if (req.body.spots != null) {
      runNamed("delete from plates where spot_id in (select id from parking_spots where household_id=$id)", { id })
      runNamed("delete from parking_spots where household_id=$id", { id })
      const ensureArray = (v) => Array.isArray(v) ? v : (v == null ? [] : (typeof v === "object" ? Object.values(v) : [v]))
      const spots = ensureArray(req.body.spots)
      spots.forEach(s => {
        const spotVal = (s && typeof s === "object" && "spot" in s) ? s.spot : s
        const spot = String(spotVal || "").trim()
        if (!spot) return
        runNamed("insert into parking_spots (household_id, spot, created_at) values ($household_id, $spot, strftime('%Y-%m-%d %H:%M:%S','now'))", { household_id: id, spot })
        const sid = get("select id from parking_spots order by id desc limit 1").id
        const plates = ensureArray(s.plates)
        plates.forEach(pl => {
          const plate = String(pl || "").trim()
          if (!plate) return
          runNamed("insert into plates (spot_id, plate, created_at) values ($spot_id, $plate, strftime('%Y-%m-%d %H:%M:%S','now'))", { spot_id: sid, plate })
        })
      })
    }
    res.json({ ok: true, id })
  } catch (e) {
    res.status(500).json({ error: e && e.message ? e.message : "update error" })
  }
})

app.get("/api/debug/buildings", (req, res) => {
  const schema = all("PRAGMA table_info(buildings)")
  const latest = all("select id, name, type, units_per_floor, total_floors, building_no, unit_no, created_at from buildings order by id desc limit 5")
  res.json({ schema, latest })
})
 
function mapHouseholdParams(body) {
  return {
    building_id: Number(body.building_id || 0),
    floor: Number(body.floor || 0),
    unit_number: Number(body.unit_number || 0),
    name: String(body.name || "").trim(),
    phone: String(body.phone || "").trim(),
    has_moved_in: body.has_moved_in ? 1 : 0,
    has_parking: body.has_parking ? 1 : 0,
    parking_spot: String(body.parking_spot || "").trim(),
    license_plate: String(body.license_plate || "").trim(),
    has_paid_fee: body.has_paid_fee ? 1 : 0
  }
}

const port = process.env.PORT || 3000
app.listen(port, () => {
  console.log("Server listening on http://localhost:" + port)
})
