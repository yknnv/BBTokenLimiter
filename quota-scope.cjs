// Shared by the BB backend and native Claude hook. Unknown models never inherit
// another model's quota; account-wide windows still apply to every model.
function family(value) {
  if (typeof value !== "string") return null;
  return (
    value
      .toLowerCase()
      .match(/(?:^|[^a-z0-9])(fable|opus|sonnet|haiku)(?=$|[^a-z0-9])/)?.[1] ||
    null
  );
}
function modelFamily(value) {
  if (typeof value !== "string") return null;
  return family(value) || value.trim().toLowerCase() || null;
}
function windowScope(window) {
  const model =
    typeof window.model === "string" ? window.model.trim().toLowerCase() : "";
  if (model)
    return /^(all|all[-_ ]models|\*)$/.test(model)
      ? null
      : family(model) || model;
  return family((window.id || "") + " " + (window.name || window.label || ""));
}
function modelMatches(scope, model) {
  if (!scope) return true;
  if (typeof model !== "string" || !model.trim()) return false;
  const actual = model.trim().toLowerCase();
  return (family(actual) || actual) === (family(scope) || scope.toLowerCase());
}
function filterQuota(quota, model) {
  return {
    ...quota,
    windows: quota.windows.filter((w) => modelMatches(windowScope(w), model)),
  };
}
module.exports = { windowScope, modelMatches, filterQuota, modelFamily };
