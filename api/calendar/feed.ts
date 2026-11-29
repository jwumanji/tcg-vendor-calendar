import { handleCalendar } from "../../server/calendar";

export default {
  fetch(request: Request) {
    return handleCalendar(request, true);
  },
};
