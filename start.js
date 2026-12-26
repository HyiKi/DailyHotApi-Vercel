import { createServer } from "node:http";
import handler from "./index.js";

const port = Number(process.env.PORT || 6688);
createServer(handler).listen(port, "127.0.0.1", () => {
  console.log("DailyHot API running on http://127.0.0.1:" + port);
});
