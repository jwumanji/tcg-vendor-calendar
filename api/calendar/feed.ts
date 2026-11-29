import { handleCalendar } from "../../server/calendar.js";

export default {
  fetch(request: Request) {
    return handleCalendar(request, true);
  },
};
