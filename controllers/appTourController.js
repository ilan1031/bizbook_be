// GET  /app-tour          the signed-in user's own tour: whether they have it,
//                          whether it has been seen, and the steps they may see
// POST /app-tour/seen     records that the user has finished or dismissed the tour
// POST /app-tour/replay   asks to be shown it again on the next sign-in
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const tour = require("../helpers/appTour");
const rbac = require("../helpers/rbac");

const Users = () => mongoose.model("user");
const actorId = (res) => String(res.locals.actor_id || res.locals.user_id);

class AppTourController {
  async get(req, res) {
    try {
      const user = res.user;
      const enabled = user?.role === "superadmin" || rbac.canDo(user, "appTour", "view");
      if (!enabled) return res.status(ST_CODES.OK).json({ status: true, data: { enabled: false, seen: true, steps: [] } });
      const me = await Users().findById(actorId(res)).select("tour_seen_at").lean();
      return res.status(ST_CODES.OK).json({
        status: true,
        data: { enabled: true, seen: Boolean(me?.tour_seen_at), seen_at: me?.tour_seen_at || null, steps: tour.stepsFor(user) },
      });
    } catch (e) {
      console.error("app tour get error", e);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't load the tour" });
    }
  }

  async seen(req, res) {
    await Users().updateOne({ _id: actorId(res) }, { $set: { tour_seen_at: new Date() } });
    return res.status(ST_CODES.OK).json({ status: true, message: "Tour marked as seen" });
  }

  async replay(req, res) {
    await Users().updateOne({ _id: actorId(res) }, { $set: { tour_seen_at: null } });
    return res.status(ST_CODES.OK).json({ status: true, message: "Tour will show again" });
  }
}

module.exports = new AppTourController();
