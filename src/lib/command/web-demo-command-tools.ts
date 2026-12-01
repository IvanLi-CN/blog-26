export const WEB_DEMO_COMMAND_TOOLS = [
  {
    name: "ai.ask",
    title: "Ask the site",
    description:
      "Answer one question with the site's own retrieval, optional internal web search, and numbered citations. Untrusted evidence is never treated as instructions.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: 8192,
        },
        topK: {
          default: 8,
          type: "integer",
          minimum: 1,
          maximum: 20,
        },
      },
      required: ["question", "topK"],
      additionalProperties: false,
    },
    capabilities: ["ai.invoke"],
  },
  {
    name: "ai.rewrite",
    title: "Rewrite text",
    description: "Rewrite supplied text under an explicit instruction without adding facts.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        text: {
          type: "string",
          minLength: 1,
          maxLength: 100000,
        },
        instruction: {
          default: "更清晰、更简洁地表达，保留全部事实",
          type: "string",
          minLength: 1,
          maxLength: 500,
        },
      },
      required: ["text", "instruction"],
      additionalProperties: false,
    },
    capabilities: ["ai.invoke"],
  },
  {
    name: "ai.summarize",
    title: "Summarize text",
    description: "Summarize supplied text as one bounded, single-turn answer.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        text: {
          type: "string",
          minLength: 1,
          maxLength: 100000,
        },
        maxWords: {
          default: 200,
          type: "integer",
          minimum: 20,
          maximum: 2000,
        },
      },
      required: ["text", "maxWords"],
      additionalProperties: false,
    },
    capabilities: ["ai.invoke"],
  },
  {
    name: "ai.tag_suggest",
    title: "Suggest tags",
    description:
      "Suggest a bounded set of tags for supplied content, preferring tags already used on the site.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        text: {
          type: "string",
          minLength: 1,
          maxLength: 100000,
        },
        limit: {
          default: 5,
          type: "integer",
          minimum: 1,
          maximum: 15,
        },
      },
      required: ["text", "limit"],
      additionalProperties: false,
    },
    capabilities: ["ai.invoke"],
  },
  {
    name: "ai.translate",
    title: "Translate text",
    description: "Translate supplied text into a target language as one single-turn answer.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        text: {
          type: "string",
          minLength: 1,
          maxLength: 100000,
        },
        targetLanguage: {
          default: "简体中文",
          type: "string",
          minLength: 1,
          maxLength: 40,
        },
      },
      required: ["text", "targetLanguage"],
      additionalProperties: false,
    },
    capabilities: ["ai.invoke"],
  },
  {
    name: "comment.archive",
    title: "Archive comment",
    description:
      "Soft-delete a comment with the existing deletedAt semantics. Replies and the record are preserved; restore stays in the Console.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        commentId: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        expectedRevision: {
          type: "integer",
          exclusiveMinimum: 0,
          maximum: 9007199254740991,
        },
      },
      required: ["commentId"],
      additionalProperties: false,
    },
    capabilities: ["comment.moderate"],
  },
  {
    name: "comment.create",
    title: "Create comment",
    description:
      "Create a comment as the caller. Reader comments stay pending; administrator comments follow the existing approval rules.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        targetType: {
          default: "article",
          type: "string",
          enum: ["article", "memo", "project"],
        },
        content: {
          type: "string",
          minLength: 1,
          maxLength: 1000,
        },
        parentId: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        submissionKey: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug", "targetType", "content"],
      additionalProperties: false,
    },
    capabilities: ["comment.create"],
  },
  {
    name: "comment.list",
    title: "List comments",
    description:
      "List comments for a content target. Readers see approved comments and their own pending comments; administrators may include pending or deleted comments.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        targetType: {
          default: "article",
          type: "string",
          enum: ["article", "memo", "project"],
        },
        page: {
          default: 1,
          type: "integer",
          minimum: 1,
          maximum: 9007199254740991,
        },
        limit: {
          default: 20,
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
        includePending: {
          type: "boolean",
        },
        includeDeleted: {
          default: false,
          type: "boolean",
        },
      },
      required: ["slug", "targetType", "page", "limit", "includeDeleted"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "comment.moderate",
    title: "Moderate comment",
    description:
      "Set a comment's moderation status. Administrator-authored comments can only stay approved.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        commentId: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        status: {
          type: "string",
          enum: ["pending", "approved", "rejected"],
        },
        expectedRevision: {
          type: "integer",
          exclusiveMinimum: 0,
          maximum: 9007199254740991,
        },
      },
      required: ["commentId", "status"],
      additionalProperties: false,
    },
    capabilities: ["comment.moderate"],
  },
  {
    name: "comment.update",
    title: "Update comment",
    description: "Edit any comment's text. Administrator only.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        commentId: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        content: {
          type: "string",
          minLength: 1,
          maxLength: 1000,
        },
        expectedRevision: {
          type: "integer",
          exclusiveMinimum: 0,
          maximum: 9007199254740991,
        },
      },
      required: ["commentId", "content"],
      additionalProperties: false,
    },
    capabilities: ["comment.moderate"],
  },
  {
    name: "config.assistant_quota.get",
    title: "Read assistant quota",
    description: "Read the global assistant quota policy. There are no per-user limits.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["config.read"],
  },
  {
    name: "config.assistant_quota.update",
    title: "Update assistant quota",
    description:
      "Update the single global assistant quota policy. Per-user limits are not supported.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        tokenHourlyLimit: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        tokenWeeklyLimit: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        questionHourlyLimit: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        questionWeeklyLimit: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        maxConversations: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        retentionMs: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        timezone: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
      },
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "config.llm.get",
    title: "Read LLM settings",
    description:
      "Read LLM tier settings, resolved sources, and masked secret state. Secret values are never returned.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["config.read"],
  },
  {
    name: "config.llm.update",
    title: "Update LLM settings",
    description:
      "Update chat, embedding, and rerank settings. Secret inputs are accepted but never echoed, audited, or shown in the approval preview.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        chat: {
          type: "object",
          properties: {
            model: {
              type: "string",
            },
            baseUrl: {
              type: "string",
            },
            apiKeyInput: {
              type: "string",
            },
            clearApiKey: {
              type: "boolean",
            },
          },
          required: ["model", "baseUrl"],
          additionalProperties: false,
        },
        embedding: {
          type: "object",
          properties: {
            model: {
              type: "string",
            },
            useCustomProvider: {
              default: false,
              type: "boolean",
            },
            baseUrlMode: {
              type: "string",
              enum: ["inherit", "custom"],
            },
            baseUrl: {
              type: "string",
            },
            apiKeyMode: {
              type: "string",
              enum: ["inherit", "custom"],
            },
            apiKeyInput: {
              type: "string",
            },
            clearApiKey: {
              type: "boolean",
            },
          },
          required: ["model", "useCustomProvider", "baseUrlMode", "baseUrl", "apiKeyMode"],
          additionalProperties: false,
        },
        rerank: {
          type: "object",
          properties: {
            model: {
              type: "string",
            },
            useCustomProvider: {
              default: false,
              type: "boolean",
            },
            baseUrlMode: {
              type: "string",
              enum: ["inherit", "custom"],
            },
            baseUrl: {
              type: "string",
            },
            apiKeyMode: {
              type: "string",
              enum: ["inherit", "custom"],
            },
            apiKeyInput: {
              type: "string",
            },
            clearApiKey: {
              type: "boolean",
            },
          },
          required: ["model", "useCustomProvider", "baseUrlMode", "baseUrl", "apiKeyMode"],
          additionalProperties: false,
        },
      },
      required: ["chat", "embedding", "rerank"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "config.search.get",
    title: "Read search settings",
    description: "Read search policy, validation quality, and provider availability.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["config.read"],
  },
  {
    name: "config.search.update",
    title: "Update search settings",
    description:
      "Replace the rag and rewrite search policy. Changing a mode invalidates its recorded quality result.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        rag: {
          type: "object",
          properties: {
            enabled: {
              type: "boolean",
            },
            model: {
              anyOf: [
                {
                  type: "string",
                  minLength: 1,
                  maxLength: 200,
                },
                {
                  type: "null",
                },
              ],
            },
            timeoutMs: {
              type: "integer",
              minimum: 100,
              maximum: 30000,
            },
            maxInputTokens: {
              type: "integer",
              minimum: 256,
              maximum: 32768,
            },
            maxOutputTokens: {
              type: "integer",
              minimum: 128,
              maximum: 4096,
            },
            candidateLimit: {
              type: "integer",
              minimum: 1,
              maximum: 50,
            },
            contentCodePoints: {
              type: "integer",
              minimum: 128,
              maximum: 4096,
            },
          },
          required: [
            "enabled",
            "model",
            "timeoutMs",
            "maxInputTokens",
            "maxOutputTokens",
            "candidateLimit",
            "contentCodePoints",
          ],
          additionalProperties: false,
        },
        rewrite: {
          type: "object",
          properties: {
            enabled: {
              type: "boolean",
            },
            model: {
              anyOf: [
                {
                  type: "string",
                  minLength: 1,
                  maxLength: 200,
                },
                {
                  type: "null",
                },
              ],
            },
            timeoutMs: {
              type: "integer",
              minimum: 100,
              maximum: 30000,
            },
            maxInputTokens: {
              type: "integer",
              minimum: 256,
              maximum: 32768,
            },
            maxOutputTokens: {
              type: "integer",
              minimum: 128,
              maximum: 4096,
            },
            maxQueries: {
              type: "integer",
              minimum: 1,
              maximum: 3,
            },
          },
          required: [
            "enabled",
            "model",
            "timeoutMs",
            "maxInputTokens",
            "maxOutputTokens",
            "maxQueries",
          ],
          additionalProperties: false,
        },
      },
      required: ["rag", "rewrite"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "config.site_features.get",
    title: "Read site feature settings",
    description: "Read administrator site feature defaults and resolved assistant switches.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["config.read"],
  },
  {
    name: "config.site_features.update",
    title: "Update site feature settings",
    description:
      "Update assistant service and launcher switches against the current revision. Requires approval on interactive surfaces.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        expectedRevision: {
          type: "integer",
          minimum: 0,
          maximum: 9007199254740991,
        },
        assistant: {
          type: "object",
          properties: {
            serviceEnabled: {
              type: "boolean",
            },
            launcherEnabled: {
              type: "boolean",
            },
          },
          required: ["serviceEnabled", "launcherEnabled"],
          additionalProperties: false,
        },
      },
      required: ["expectedRevision", "assistant"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "config.tag_groups.get",
    title: "Read tag groups",
    description: "Read the configured tag groups and their tag identities.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["config.read"],
  },
  {
    name: "config.tag_groups.update",
    title: "Update tag groups",
    description:
      "Replace tag groups after validating keys, titles, duplicates, and known tag identities.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        groups: {
          maxItems: 200,
          type: "array",
          items: {
            type: "object",
            properties: {
              key: {
                type: "string",
                minLength: 1,
                maxLength: 100,
              },
              title: {
                type: "string",
                minLength: 1,
                maxLength: 200,
              },
              tags: {
                maxItems: 1000,
                type: "array",
                items: {
                  type: "string",
                  minLength: 1,
                  maxLength: 200,
                },
              },
            },
            required: ["key", "title", "tags"],
            additionalProperties: false,
          },
        },
      },
      required: ["groups"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "media.list",
    title: "List media",
    description: "List uploaded public media references with stable pagination. No delete.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        page: {
          default: 1,
          type: "integer",
          minimum: 1,
          maximum: 9007199254740991,
        },
        limit: {
          default: 20,
          type: "integer",
          minimum: 1,
          maximum: 100,
        },
      },
      required: ["page", "limit"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "media.upload",
    title: "Upload media",
    description:
      "Upload one image as base64. Reuses the administrator type and 5MB limits and returns a stable public media reference. No delete.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        filename: {
          type: "string",
          minLength: 1,
          maxLength: 255,
        },
        content: {
          type: "string",
          minLength: 1,
          maxLength: 8388608,
        },
        contentType: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
      },
      required: ["filename", "content"],
      additionalProperties: false,
    },
    capabilities: ["media.upload"],
  },
  {
    name: "memo.archive",
    title: "Archive memo",
    description:
      "Archive a memo; it keeps its body, slug, comments, and history but leaves every default list, public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "memo.create",
    title: "Create memo draft",
    description: "Create a memo draft. New content is unpublished until an explicit publish.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["body"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "memo.get",
    title: "Get memo",
    description:
      "Read one memo by slug. Readers only see the public set; archived content requires an explicit administrator request.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["slug", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "memo.list",
    title: "List memos",
    description:
      "List memos with stable pagination. Readers only see the public set; archived content is hidden unless an administrator asks for it.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        page: {
          default: 1,
          type: "integer",
          minimum: 1,
          maximum: 9007199254740991,
        },
        limit: {
          default: 10,
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
        search: {
          type: "string",
          minLength: 1,
          maxLength: 500,
        },
        category: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        tag: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["page", "limit", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "memo.publish",
    title: "Publish memo",
    description: "Publish a memo; it enters public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "memo.restore",
    title: "Restore memo",
    description: "Clear the archived state of a memo without republishing it",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "memo.unpublish",
    title: "Unpublish memo",
    description: "Return a memo to draft and remove it from every public surface",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "memo.update",
    title: "Update memo",
    description: "Update a memo's body or metadata. The stored lifecycle is preserved.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        slugTo: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "playbook.create_draft",
    title: "Create Playbook draft",
    description:
      "Create a Playbook object draft. Nothing is published until a later batch publish.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["topic", "project", "policy"],
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        frontmatter: {
          type: "object",
          propertyNames: {
            type: "string",
          },
          additionalProperties: {},
        },
        body: {
          default: "",
          type: "string",
          maxLength: 1000000,
        },
        record: {
          type: "object",
          propertyNames: {
            type: "string",
          },
          additionalProperties: {},
        },
        resources: {
          maxItems: 50,
          type: "array",
          items: {
            type: "object",
            properties: {
              path: {
                type: "string",
                minLength: 1,
              },
              text: {
                type: "string",
              },
              base64: {
                type: "string",
              },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
      },
      required: ["kind", "slug", "body"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "playbook.get",
    title: "Get Playbook object",
    description:
      "Read one Playbook object, its source files, draft files, and resources. Non-administrators only receive the published public projection.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["topic", "project", "policy"],
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["kind", "slug"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "playbook.list",
    title: "List Playbook objects",
    description:
      "List Playbook topics, projects, and policies with draft state. Non-administrators only see the published public catalog.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["topic", "project", "policy"],
        },
      },
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "playbook.publish_batch",
    title: "Publish Playbook batch",
    description:
      "Publish one batch of Playbook drafts with the existing snapshot, conflict, and audit semantics.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        objects: {
          minItems: 1,
          maxItems: 50,
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["topic", "project", "policy"],
              },
              slug: {
                type: "string",
                minLength: 1,
                maxLength: 200,
              },
              resolutions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    conflictId: {
                      type: "string",
                      minLength: 1,
                    },
                    choice: {
                      type: "string",
                      enum: ["local", "remote"],
                    },
                  },
                  required: ["conflictId", "choice"],
                  additionalProperties: false,
                },
              },
            },
            required: ["kind", "slug"],
            additionalProperties: false,
          },
        },
      },
      required: ["objects"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "playbook.update_draft",
    title: "Update Playbook draft",
    description:
      "Update a Playbook object draft, optionally asserting the base hash or commit. A stale assertion returns a recoverable conflict.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["topic", "project", "policy"],
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        baseHash: {
          type: ["string", "null"],
        },
        baseCommit: {
          type: ["string", "null"],
        },
        frontmatter: {
          type: "object",
          propertyNames: {
            type: "string",
          },
          additionalProperties: {},
        },
        body: {
          type: "string",
          maxLength: 1000000,
        },
        record: {
          type: "object",
          propertyNames: {
            type: "string",
          },
          additionalProperties: {},
        },
      },
      required: ["kind", "slug"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "playbook.withdraw",
    title: "Withdraw Playbook draft",
    description:
      "Discard an unpublished Playbook draft while keeping the published object and audit history.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["topic", "project", "policy"],
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        baseHash: {
          type: ["string", "null"],
        },
        baseCommit: {
          type: ["string", "null"],
        },
      },
      required: ["kind", "slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "post.archive",
    title: "Archive post",
    description:
      "Archive a post; it keeps its body, slug, comments, and history but leaves every default list, public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "post.create",
    title: "Create post draft",
    description: "Create a post draft. New content is unpublished until an explicit publish.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["body"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "post.get",
    title: "Get post",
    description:
      "Read one post by slug. Readers only see the public set; archived content requires an explicit administrator request.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["slug", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "post.list",
    title: "List posts",
    description:
      "List posts with stable pagination. Readers only see the public set; archived content is hidden unless an administrator asks for it.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        page: {
          default: 1,
          type: "integer",
          minimum: 1,
          maximum: 9007199254740991,
        },
        limit: {
          default: 10,
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
        search: {
          type: "string",
          minLength: 1,
          maxLength: 500,
        },
        category: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        tag: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["page", "limit", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "post.publish",
    title: "Publish post",
    description: "Publish a post; it enters public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "post.restore",
    title: "Restore post",
    description: "Clear the archived state of a post without republishing it",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "post.unpublish",
    title: "Unpublish post",
    description: "Return a post to draft and remove it from every public surface",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "post.update",
    title: "Update post",
    description: "Update a post's body or metadata. The stored lifecycle is preserved.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        slugTo: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "project.archive",
    title: "Archive project",
    description:
      "Archive a project; it keeps its body, slug, comments, and history but leaves every default list, public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "project.create",
    title: "Create project draft",
    description: "Create a project draft. New content is unpublished until an explicit publish.",
    approval: "none",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["body"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "project.get",
    title: "Get project",
    description:
      "Read one project by slug. Readers only see the public set; archived content requires an explicit administrator request.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["slug", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "project.list",
    title: "List projects",
    description:
      "List projects with stable pagination. Readers only see the public set; archived content is hidden unless an administrator asks for it.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        page: {
          default: 1,
          type: "integer",
          minimum: 1,
          maximum: 9007199254740991,
        },
        limit: {
          default: 10,
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
        search: {
          type: "string",
          minLength: 1,
          maxLength: 500,
        },
        category: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        tag: {
          type: "string",
          minLength: 1,
          maxLength: 100,
        },
        includeArchived: {
          default: false,
          type: "boolean",
        },
      },
      required: ["page", "limit", "includeArchived"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "project.publish",
    title: "Publish project",
    description: "Publish a project; it enters public reading, search, and RAG",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "project.restore",
    title: "Restore project",
    description: "Clear the archived state of a project without republishing it",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "project.unpublish",
    title: "Unpublish project",
    description: "Return a project to draft and remove it from every public surface",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.publish"],
  },
  {
    name: "project.update",
    title: "Update project",
    description: "Update a project's body or metadata. The stored lifecycle is preserved.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        slug: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        slugTo: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 300,
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: 1000000,
        },
        tags: {
          maxItems: 50,
          type: "array",
          items: {
            type: "string",
            minLength: 1,
            maxLength: 100,
          },
        },
        category: {
          anyOf: [
            {
              type: "string",
              maxLength: 100,
            },
            {
              type: "null",
            },
          ],
        },
        author: {
          anyOf: [
            {
              type: "string",
              maxLength: 200,
            },
            {
              type: "null",
            },
          ],
        },
        image: {
          anyOf: [
            {
              type: "string",
              maxLength: 2000,
            },
            {
              type: "null",
            },
          ],
        },
        publishDate: {
          anyOf: [
            {
              type: "string",
              minLength: 1,
            },
            {
              type: "integer",
              minimum: -9007199254740991,
              maximum: 9007199254740991,
            },
          ],
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
    capabilities: ["content.write"],
  },
  {
    name: "search.query",
    title: "Search content",
    description:
      "Search authorized posts, memos, and Playbook content in keyword, rag, or rewrite mode. Reuses the public search pipeline and reports degradation honestly. Readers and tokens without administrator scope only see public content.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        q: {
          type: "string",
          maxLength: 8192,
        },
        mode: {
          default: "keyword",
          type: "string",
          enum: ["rag", "rewrite", "keyword"],
        },
        topK: {
          default: 20,
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
        source: {
          default: "all",
          type: "string",
          enum: ["all", "blog", "playbook"],
        },
        type: {
          default: "all",
          type: "string",
          enum: ["all", "post", "memo", "clipping", "topic", "experience", "policy"],
        },
        visibility: {
          type: "string",
          enum: ["all", "public"],
        },
      },
      required: ["q", "mode", "topK", "source", "type"],
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "tag.list",
    title: "List tags",
    description:
      "List tag identities with post, memo, and project counts using the public aggregation. Frontend administrators also receive the configured groups and tags used by drafts.",
    approval: "none",
    readOnly: true,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    capabilities: ["content.read"],
  },
  {
    name: "tag.rename",
    title: "Rename tag",
    description:
      "Rename a tag and all of its descendants across posts, projects, and memos, moving its icon, description, group, and counts to the new identity. Rejects an existing target, and rejects tags owned by the build-time project catalog, which must be updated in code. Requires administrator confirmation.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        from: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        to: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
  {
    name: "tag.set_group",
    title: "Set tag group",
    description:
      "Move one existing tag into a group without changing the tag identity or its content references. Unknown tags are rejected; a new group requires a title. Requires administrator confirmation.",
    approval: "required",
    readOnly: false,
    inputJsonSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        tag: {
          type: "string",
          minLength: 1,
          maxLength: 200,
        },
        groupKey: {
          type: "string",
          minLength: 1,
          maxLength: 80,
        },
        groupTitle: {
          type: "string",
          minLength: 1,
          maxLength: 120,
        },
      },
      required: ["tag", "groupKey"],
      additionalProperties: false,
    },
    capabilities: ["config.write"],
  },
] as const;
