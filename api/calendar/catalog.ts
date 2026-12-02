import { handleCalendarCatalog } from "../../server/calendarCatalog.ts";

export default {
  fetch(request: Request) {
    return handleCalendarCatalog(request);
  },
};
