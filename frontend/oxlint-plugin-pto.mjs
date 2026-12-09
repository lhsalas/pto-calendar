const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require apiRequest instead of raw fetch()',
    },
    schema: [],
    messages: {
      restricted:
        "Use apiRequest from '../../api/client' (or a relative path) instead of raw fetch(). See issue #77.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee?.type === 'Identifier' && node.callee.name === 'fetch') {
          context.report({ node, messageId: 'restricted' });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'pto' },
  rules: { 'no-restricted-fetch': rule },
};

export default plugin;
