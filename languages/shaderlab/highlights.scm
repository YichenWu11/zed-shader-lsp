(comment) @comment

(string) @string

(number) @number

(identifier) @variable

[
  "Shader"
  "Properties"
  "SubShader"
  "Pass"
  "Tags"
  "Name"
  "LOD"
  "UsePass"
  "GrabPass"
  "PackageRequirements"
  "CustomEditor"
  "CustomEditorForRenderPipeline"
  "Fallback"
  "Dependency"
  "Stencil"
] @keyword

[
  "HLSLPROGRAM"
  "HLSLINCLUDE"
  "ENDHLSL"
  "CGPROGRAM"
  "CGINCLUDE"
  "ENDCG"
  "GLSLPROGRAM"
  "ENDGLSL"
] @keyword.directive

(fallback
  "Off" @constant.builtin)

(shader
  name: (string) @string.special)

(name
  (string) @label)

(use_pass
  (string) @label)

(command_name) @keyword

(stencil_field) @property

(render_state
  argument: (identifier) @constant)

(legacy_command
  argument: (identifier) @constant)

(stencil_operation
  value: (identifier) @constant)

(legacy_block
  (identifier) @constant)

(property
  name: (identifier) @property)

(property_reference
  name: (identifier) @property)

(property_type) @type.builtin

(property_type
  (identifier) @type.builtin)

[
  "Range"
  "Vector"
] @type.builtin

(attribute
  name: (identifier) @attribute)

(attribute_arguments) @variable.parameter

(tag
  key: (string) @property)

(dependency
  key: (string) @property)

(package_requirement
  package: (string) @string.special)

[
  "{"
  "}"
  "("
  ")"
  "["
  "]"
] @punctuation.bracket

[
  ","
  ":"
] @punctuation.delimiter

[
  "="
  "*"
  "+"
] @operator
