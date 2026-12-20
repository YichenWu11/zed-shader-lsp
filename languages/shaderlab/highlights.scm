(comment) @comment

(string_literal) @string
(number_literal) @number
(true) @boolean
(false) @boolean

(primitive_type) @type.builtin
(type_identifier) @type
(field_identifier) @property

(preproc_directive) @keyword.directive

[
  "if"
  "else"
  "for"
  "while"
  "do"
  "switch"
  "case"
  "default"
  "break"
  "continue"
  "return"
  "struct"
  "const"
  "static"
  "extern"
] @keyword

((identifier) @keyword
  (#any-of? @keyword
    "Shader"
    "Properties"
    "SubShader"
    "Pass"
    "Tags"
    "LOD"
    "FallBack"
    "Fallback"
    "CustomEditor"
    "UsePass"
    "GrabPass"
    "Blend"
    "BlendOp"
    "ZWrite"
    "ZTest"
    "Cull"
    "ColorMask"
    "Stencil"
    "Offset"
    "Name"
    "HLSLPROGRAM"
    "ENDHLSL"
    "HLSLINCLUDE"
    "CGPROGRAM"
    "ENDCG"
    "CGINCLUDE"
    "discard"
    "cbuffer"
    "tbuffer"
    "uniform"
    "in"
    "out"
    "inout"
    "groupshared"
    "register"
    "packoffset"))

((type_identifier) @keyword
  (#any-of? @keyword
    "Shader"
    "Properties"
    "SubShader"
    "Pass"
    "Tags"
    "LOD"
    "FallBack"
    "Fallback"
    "CustomEditor"
    "UsePass"
    "GrabPass"
    "Blend"
    "BlendOp"
    "ZWrite"
    "ZTest"
    "Cull"
    "ColorMask"
    "Stencil"
    "HLSLPROGRAM"
    "ENDHLSL"
    "HLSLINCLUDE"
    "CGPROGRAM"
    "ENDCG"
    "CGINCLUDE"))

(call_expression
  function: (identifier) @function)

(call_expression
  function: (field_expression
    field: (field_identifier) @function.method))

(function_declarator
  declarator: (identifier) @function)

(preproc_def
  name: (identifier) @constant)

[
  "("
  ")"
  "{"
  "}"
  "["
  "]"
] @punctuation.bracket

[
  ","
  ";"
  ":"
  "."
] @punctuation.delimiter
