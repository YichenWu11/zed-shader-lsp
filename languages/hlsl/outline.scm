(struct_specifier
  "struct" @context
  name: (type_identifier) @name) @item

(cbuffer_specifier
  "cbuffer" @context
  name: (_) @name) @item

(function_definition
  declarator: (function_declarator
    declarator: (identifier) @name)) @item

(preproc_def
  name: (identifier) @name) @item

(preproc_function_def
  name: (identifier) @name) @item
