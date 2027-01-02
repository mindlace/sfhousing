// oxlint has no `no-restricted-syntax`: this is the one thing it was used for (.oxlintrc.json).
const message =
  'Use exp/log from src/lib/timelapse/math.ts (determinism, stage-calibration §4.1a).';

export default {
  meta: { name: 'determinism' },
  rules: {
    'no-power': {
      create: (context) => ({
        "BinaryExpression[operator='**']": (node) => context.report({ node, message }),
        "AssignmentExpression[operator='**=']": (node) => context.report({ node, message })
      })
    }
  }
};
