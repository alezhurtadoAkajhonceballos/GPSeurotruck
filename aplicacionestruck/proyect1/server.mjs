// Servidor estático mínimo para TruckNav EU Pro.
// Acepta --host y --port como argumentos (los reenvía npm run dev -- ...).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const argValue = (name, def) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
};
const host = argValue("--host", "localhost");
const port = parseInt(argValue("--port", "7100"), 10);
const root = normalize(fileURLToPath(new URL(".", import.meta.url))).replace(/[\\/]+$/, "");
const ORS_URL = "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson";
const MAX_BODY_BYTES = 16 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    let tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (tooLarge) {
        const error = new Error("Request body too large");
        error.statusCode = 413;
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        const error = new Error("Invalid JSON");
        error.statusCode = 400;
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function getORSRequest(body) {
  const coordinates = body?.coordinates;
  const restrictions = body?.options?.profile_params?.restrictions;
  const validNumber = (value, min, max) =>
    typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
  const validPoint = (point) =>
    Array.isArray(point) && point.length === 2 &&
    validNumber(point[0], -180, 180) && validNumber(point[1], -90, 90);

  if (
    !Array.isArray(coordinates) || coordinates.length !== 2 ||
    !coordinates.every(validPoint) ||
    !validNumber(restrictions?.height, 1, 6) ||
    !validNumber(restrictions?.weight, 1, 80) ||
    !validNumber(restrictions?.width, 1, 4) ||
    !validNumber(restrictions?.length, 3, 30) ||
    typeof restrictions?.hazmat !== "boolean"
  ) {
    return null;
  }

  return {
    coordinates,
    options: {
      vehicle_type: "hgv",
      profile_params: {
        restrictions: {
          height: restrictions.height,
          weight: restrictions.weight,
          width: restrictions.width,
          length: restrictions.length,
          hazmat: restrictions.hazmat
        }
      }
    },
    instructions: true,
    language: "es",
    units: "m"
  };
}

async function handleHGVRoute(req, res) {
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" });
    res.end("Method Not Allowed");
    return;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) {
        sendJson(res, 403, { error: "forbidden_origin" });
        return;
      }
    } catch {
      sendJson(res, 403, { error: "forbidden_origin" });
      return;
    }
  }

  if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    sendJson(res, 415, { error: "content_type_must_be_json" });
    return;
  }

  const apiKey = process.env.ORS_API_KEY?.trim();
  if (!apiKey) {
    sendJson(res, 503, { error: "hgv_not_configured" });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    sendJson(res, error.statusCode || 400, { error: "invalid_request" });
    return;
  }

  const orsRequest = getORSRequest(body);
  if (!orsRequest) {
    sendJson(res, 400, { error: "invalid_route_parameters" });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const orsResponse = await fetch(ORS_URL, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
        Accept: "application/geo+json"
      },
      body: JSON.stringify(orsRequest),
      signal: controller.signal
    });
    const responseBody = await orsResponse.text();
    res.writeHead(orsResponse.status, {
      "Content-Type": orsResponse.ok ? "application/geo+json" : "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(orsResponse.ok ? responseBody : JSON.stringify({ error: "upstream_route_failed" }));
  } catch {
    sendJson(res, 502, { error: "route_service_unavailable" });
  } finally {
    clearTimeout(timeout);
  }
}

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path === "/api/route") {
      await handleHGVRoute(req, res);
      return;
    }
    let staticPath = path;
    if (staticPath === "/") staticPath = "/index.html";
    const file = normalize(join(root, staticPath));
    if (!file.startsWith(root + sep) && file !== root) {
      res.writeHead(403); res.end("Forbidden"); return;
    }
    const data = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("Not found");
  }
}).listen(port, host, () => {
  console.log(`TruckNav EU Pro listo en http://${host}:${port}/`);
});