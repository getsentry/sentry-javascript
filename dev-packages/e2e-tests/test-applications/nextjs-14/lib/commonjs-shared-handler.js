module.exports = function sharedHandler(req) {
  throw new Error(`commonjs-shared-handler-error ${req.url}`);
};
